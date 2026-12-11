// 中国象棋联机服务器：托管 public/ 静态页面 + WebSocket 同步
// - 房间：同一房间名的人在一起；先进来的两人分坐红黑，其余观战
// - 走棋由服务器按规则校验，再广播给房间里所有人（含观战者）
// - 悔棋 / 求和 / 认输 / 再来一局（交换先后手）/ 聊天 / 断线重连保座
// 运行：node server.js [端口]    环境变量 PORT / ROOM_PASSWORD
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 规则引擎与浏览器共用同一个文件（经典脚本，UMD 写法）
const X = loadRules();
function loadRules() {
  const code = fs.readFileSync(path.join(__dirname, 'public', 'xiangqi.js'), 'utf8');
  const module = { exports: {} };
  new Function('module', code)(module);
  return module.exports;
}
const PORT = Number(process.env.PORT || process.argv[2] || 5220);
const PASSWORD = process.env.ROOM_PASSWORD ?? '123';
const MAX_PER_ROOM = 50;
/** 棋手掉线后保留座位的时间；对局中超时未回判负 */
const SEAT_KEEP_MS = Number(process.env.SEAT_KEEP_MS || 60000);
const SIDE_NAME = { r: '红方', b: '黑方' };

// ---------- 静态文件 ----------
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon',
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') return res.end('ok');
  if (url.pathname === '/api/rooms') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify(roomList()));
  }
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  if (!p) p = 'index.html';
  const file = path.join(PUBLIC, p);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------- 房间 ----------
/**
 * room: { id, members: Map<cid, member>, seats: {r: cid|null, b: cid|null},
 *         board, turn, history[], status: 'waiting'|'playing'|'over', result, pending, ready, chat[] }
 * member: { cid, name, ws, online, timer }
 */
const rooms = new Map();
const lobby = new Set(); // 还没进房间的连接，用来推送房间列表

function send(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

function roomList() {
  return [...rooms.values()].map((r) => ({
    id: r.id,
    status: r.status,
    red: r.seats.r ? r.members.get(r.seats.r)?.name : null,
    black: r.seats.b ? r.members.get(r.seats.b)?.name : null,
    people: r.members.size,
  }));
}
let lobbyTimer = null;
function pushLobby() {
  if (lobbyTimer) return;
  lobbyTimer = setTimeout(() => {
    lobbyTimer = null;
    const msg = { t: 'rooms', rooms: roomList() };
    for (const ws of lobby) send(ws, msg);
  }, 200);
}

function newRoom(id) {
  const room = { id, members: new Map(), seats: { r: null, b: null }, chat: [] };
  resetGame(room);
  rooms.set(id, room);
  return room;
}

function resetGame(room) {
  room.board = X.initialBoard();
  room.turn = 'r';
  room.history = [];
  room.result = null;
  room.pending = null;
  room.ready = { r: false, b: false };
  room.status = 'waiting';
}

function seatOf(room, cid) {
  if (room.seats.r === cid) return 'r';
  if (room.seats.b === cid) return 'b';
  return null;
}

function sys(room, text) {
  const item = { sys: true, text, ts: Date.now() };
  room.chat.push(item);
  if (room.chat.length > 60) room.chat.shift();
  broadcastRaw(room, { t: 'chat', ...item });
}

function broadcastRaw(room, msg) {
  const s = JSON.stringify(msg);
  for (const m of room.members.values()) if (m.ws && m.ws.readyState === 1) m.ws.send(s);
}

function playerInfo(room, side) {
  const cid = room.seats[side];
  if (!cid) return null;
  const m = room.members.get(cid);
  return { name: m.name, online: m.online, ready: room.ready[side] };
}

function snapshot(room, cid) {
  const last = room.history[room.history.length - 1];
  return {
    t: 'state',
    room: room.id,
    you: { cid, seat: seatOf(room, cid) },
    status: room.status,
    board: room.board,
    turn: room.turn,
    check: room.status === 'playing' && X.inCheck(room.board, room.turn),
    lastMove: last ? { from: last.from, to: last.to } : null,
    moves: room.history.map((h) => h.text),
    result: room.result,
    pending: room.pending,
    players: { r: playerInfo(room, 'r'), b: playerInfo(room, 'b') },
    spectators: [...room.members.values()].filter((m) => !seatOf(room, m.cid)).map((m) => ({ name: m.name, online: m.online })),
  };
}

function sync(room) {
  for (const m of room.members.values()) send(m.ws, snapshot(room, m.cid));
  pushLobby();
}

function maybeStart(room) {
  if (room.status === 'waiting' && room.seats.r && room.seats.b) {
    resetGame(room);
    room.status = 'playing';
    sys(room, `对局开始：${room.members.get(room.seats.r).name}（红） vs ${room.members.get(room.seats.b).name}（黑），红方先行`);
  }
}

/** 座位有变化时：结束的棋局保留到有人补位；满两人自动开新局 */
function seatsChanged(room) {
  if (room.status === 'over' && room.seats.r && room.seats.b) resetGame(room);
  maybeStart(room);
}

function endGame(room, winner, reason) {
  room.status = 'over';
  room.result = { winner, reason };
  room.pending = null;
  room.ready = { r: false, b: false };
  sys(room, winner ? `${SIDE_NAME[winner]}胜（${reason}）` : `和棋（${reason}）`);
}

function freeSeat(room, side) {
  room.seats[side] = null;
  room.ready[side] = false;
}

function removeMember(room, m) {
  clearTimeout(m.timer);
  const side = seatOf(room, m.cid);
  if (side) {
    if (room.status === 'playing') endGame(room, X.other(side), `${m.name} 离开`);
    freeSeat(room, side);
    seatsChanged(room);
  }
  room.members.delete(m.cid);
  if (!room.members.size) { rooms.delete(room.id); pushLobby(); return; }
  sys(room, `${m.name} 离开了房间`);
  sync(room);
}

function cleanName(s) {
  return String(s ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 12);
}

// ---------- 消息处理 ----------
function handle(ws, m) {
  if (m.t === 'ping') return send(ws, { t: 'pong', ts: m.ts });
  if (m.t === 'rooms') return send(ws, { t: 'rooms', rooms: roomList() });

  if (m.t === 'join') {
    if (PASSWORD && String(m.password ?? '') !== PASSWORD) return send(ws, { t: 'error', code: 'password', msg: '密码错误' });
    const id = cleanName(m.room) || '大厅';
    if (ws.room) leave(ws);
    let room = rooms.get(id) || newRoom(id);
    let cid = typeof m.cid === 'string' && /^[\w-]{8,40}$/.test(m.cid) ? m.cid : null;
    let me = cid && room.members.get(cid);
    if (me && me.online) { me = null; cid = null; } // 同一身份已在线（如复制了标签页），换个新身份
    if (!me && room.members.size >= MAX_PER_ROOM) {
      if (!room.members.size) rooms.delete(id);
      return send(ws, { t: 'error', code: 'full', msg: '这个房间人满了，换个房间名' });
    }
    const name = cleanName(m.name) || '棋友' + Math.floor(Math.random() * 900 + 100);
    let rejoined = false;
    if (me) {
      clearTimeout(me.timer);
      me.ws = ws; me.online = true; me.name = name;
      rejoined = true;
    } else {
      cid = crypto.randomUUID();
      me = { cid, name, ws, online: true, timer: null };
      room.members.set(cid, me);
    }
    ws.room = room; ws.me = me;
    lobby.delete(ws);
    send(ws, { t: 'welcome', cid, room: room.id, name, history: room.chat });
    if (rejoined) sys(room, `${name} 回来了`);
    else {
      let seat = null;
      if (!m.watch) seat = !room.seats.r ? 'r' : !room.seats.b ? 'b' : null;
      if (seat) room.seats[seat] = cid;
      sys(room, `${name} 进入房间${seat ? `，执${SIDE_NAME[seat]}` : '，观战'}`);
      if (seat) seatsChanged(room);
    }
    return sync(room);
  }

  const room = ws.room, me = ws.me;
  if (!room || !me) return;
  const side = seatOf(room, me.cid);
  const err = (msg) => send(ws, { t: 'error', msg });

  switch (m.t) {
    case 'leave':
      leave(ws);
      lobby.add(ws);
      send(ws, { t: 'rooms', rooms: roomList() });
      return;

    case 'chat': {
      const text = String(m.text ?? '').trim().slice(0, 120);
      if (!text) return;
      const item = { name: me.name, seat: side, text, ts: Date.now() };
      room.chat.push(item);
      if (room.chat.length > 60) room.chat.shift();
      return broadcastRaw(room, { t: 'chat', ...item });
    }

    case 'move': {
      if (room.status !== 'playing') return err('对局尚未开始');
      if (side !== room.turn) return err('还没轮到你');
      if (!X.isLegalMove(room.board, side, m.from, m.to)) return err('这步棋不合规则');
      const piece = room.board[m.from[0]][m.from[1]];
      const captured = room.board[m.to[0]][m.to[1]];
      const text = X.notation(room.board, m.from, m.to);
      room.board = X.applyMove(room.board, m.from, m.to);
      room.history.push({ from: m.from, to: m.to, piece, captured, side, text });
      room.turn = X.other(side);
      room.pending = null;
      if (!X.hasLegalMove(room.board, room.turn)) {
        endGame(room, side, X.inCheck(room.board, room.turn) ? '绝杀' : '困毙');
      }
      return sync(room);
    }

    case 'sit': {
      const want = m.side === 'r' || m.side === 'b' ? m.side : null;
      if (!want) return;
      if (side) return err('你已经在座位上了');
      if (room.status === 'playing') return err('对局进行中，不能入座');
      if (room.seats[want]) return err('这个座位有人了');
      room.seats[want] = me.cid;
      sys(room, `${me.name} 入座${SIDE_NAME[want]}`);
      seatsChanged(room);
      return sync(room);
    }

    case 'stand': {
      if (!side) return;
      if (room.status === 'playing') return err('对局进行中，请先认输或求和');
      freeSeat(room, side);
      sys(room, `${me.name} 离开座位，开始观战`);
      seatsChanged(room);
      return sync(room);
    }

    case 'resign':
      if (!side || room.status !== 'playing') return;
      endGame(room, X.other(side), `${me.name} 认输`);
      return sync(room);

    case 'request': { // 悔棋 undo / 求和 draw
      if (!side || room.status !== 'playing') return;
      if (m.kind !== 'undo' && m.kind !== 'draw') return;
      if (room.pending) return err('已有请求在等待回应');
      if (m.kind === 'undo') {
        const n = room.turn === side ? 2 : 1;
        if (room.history.length < n) return err('还没有可以悔的棋');
      }
      room.pending = { kind: m.kind, from: side };
      sys(room, `${me.name} 请求${m.kind === 'undo' ? '悔棋' : '和棋'}`);
      return sync(room);
    }

    case 'reply': {
      const p = room.pending;
      if (!p || !side || side === p.from || room.status !== 'playing') return;
      room.pending = null;
      const what = p.kind === 'undo' ? '悔棋' : '和棋';
      if (!m.accept) {
        sys(room, `${me.name} 拒绝了${what}`);
      } else if (p.kind === 'draw') {
        endGame(room, null, '双方同意');
      } else {
        const n = room.turn === p.from ? 2 : 1;
        for (let i = 0; i < n && room.history.length; i++) {
          const h = room.history.pop();
          room.board[h.from[0]][h.from[1]] = h.piece;
          room.board[h.to[0]][h.to[1]] = h.captured;
          room.turn = h.side;
        }
        sys(room, `${me.name} 同意悔棋，退回 ${n} 步`);
      }
      return sync(room);
    }

    case 'cancel': // 撤回自己的请求
      if (room.pending && room.pending.from === side) { room.pending = null; sync(room); }
      return;

    case 'ready': { // 对局结束后“再来一局”，双方都点后交换先后手开新局
      if (!side || room.status !== 'over') return;
      room.ready[side] = true;
      if (room.ready.r && room.ready.b) {
        [room.seats.r, room.seats.b] = [room.seats.b, room.seats.r];
        resetGame(room);
        sys(room, '双方交换先后手');
        maybeStart(room);
      } else {
        sys(room, `${me.name} 准备再来一局`);
      }
      return sync(room);
    }
  }
}

/** 主动离开房间 */
function leave(ws) {
  const room = ws.room, me = ws.me;
  ws.room = null; ws.me = null;
  if (room && me && room.members.get(me.cid) === me) removeMember(room, me);
}

/** 连接断开：观战者直接移除；棋手保留座位一段时间等重连 */
function disconnect(ws) {
  lobby.delete(ws);
  const room = ws.room, me = ws.me;
  if (!room || !me || me.ws !== ws) return;
  if (!seatOf(room, me.cid)) return leave(ws);
  me.online = false; me.ws = null;
  sys(room, `${me.name} 掉线了，等待重连（${Math.round(SEAT_KEEP_MS / 1000)} 秒）`);
  me.timer = setTimeout(() => {
    if (!me.online && room.members.get(me.cid) === me) removeMember(room, me);
  }, SEAT_KEEP_MS);
  sync(room);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.room = null; ws.me = null;
  lobby.add(ws);
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    try { handle(ws, m); } catch (e) { console.error(e); }
  });
  ws.on('close', () => disconnect(ws));
});

// 心跳：清掉死连接
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 15000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`中国象棋联机服务器已启动  密码=${PASSWORD || '（无）'}`);
  console.log(`  本机:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) console.log(`  局域网: http://${a.address}:${PORT}`);
});
