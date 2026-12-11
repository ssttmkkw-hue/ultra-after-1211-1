// 无头联机测试：起服务器 → 两人对弈 + 第三人观战，走棋/悔棋/求和/认输/再来一局/掉线重连
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const PORT = 5298;
const srv = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url)), String(PORT)], {
  stdio: 'ignore', env: { ...process.env, ROOM_PASSWORD: '123', SEAT_KEEP_MS: '600' },
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? '✔ ' : '✘ ') + m); if (!c) fails++; };

function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const c = { ws, msgs: [] };
  ws.on('message', (d) => {
    const m = JSON.parse(d); c.msgs.push(m);
    if (m.t === 'state') c.s = m;
    if (m.t === 'welcome') c.w = m;
  });
  c.send = (m) => ws.send(JSON.stringify(m));
  c.open = new Promise((r) => ws.on('open', r));
  c.find = (f) => c.msgs.find(f);
  c.errs = () => c.msgs.filter((m) => m.t === 'error').map((m) => m.msg);
  return c;
}
const join = async (c, name, extra = {}) => { await c.open; c.send({ t: 'join', password: '123', room: '测试', name, ...extra }); await wait(120); };

await wait(500);
const bad = client(); await bad.open; bad.send({ t: 'join', password: 'x', room: '测试', name: '坏人' }); await wait(100);
ok(bad.find((m) => m.code === 'password'), '错误密码被拒');

const A = client(), B = client(), C = client();
await join(A, '甲');
ok(A.s.you.seat === 'r' && A.s.status === 'waiting', '第一人执红，等待对手');
await join(B, '乙');
ok(B.s.you.seat === 'b' && B.s.status === 'playing', '第二人执黑，自动开局');
await join(C, '丙');
ok(C.s.you.seat === null && C.s.spectators.some((s) => s.name === '丙'), '第三人自动观战');

B.send({ t: 'move', from: [0, 7], to: [2, 6] }); await wait(80);
ok(B.errs().includes('还没轮到你'), '没轮到时不能走');
A.send({ t: 'move', from: [9, 0], to: [5, 0] }); await wait(80);
ok(A.errs().includes('这步棋不合规则'), '非法走法被拒（车被兵挡住）');
C.send({ t: 'move', from: [7, 7], to: [7, 4] }); await wait(80);
ok(C.s.moves.length === 0, '观战者不能走棋');

A.send({ t: 'move', from: [7, 7], to: [7, 4] }); await wait(100);
ok(C.s.moves[0] === '炮二平五' && C.s.board[7][4] === 'rC' && C.s.turn === 'b', '红走棋，观战者同步看到“炮二平五”');
B.send({ t: 'move', from: [0, 7], to: [2, 6] }); await wait(100);
ok(A.s.moves[1] === '马8进7', '黑走棋“马8进7”');

A.send({ t: 'request', kind: 'undo' }); await wait(80);
ok(B.s.pending && B.s.pending.kind === 'undo', '黑方收到悔棋请求');
C.send({ t: 'reply', accept: true }); await wait(80);
ok(A.s.pending, '观战者无法代替回应');
B.send({ t: 'reply', accept: true }); await wait(100);
ok(A.s.moves.length === 0 && A.s.turn === 'r' && A.s.board[7][7] === 'rC', '同意悔棋：轮到红方时退回两步');

A.send({ t: 'move', from: [7, 7], to: [7, 4] }); await wait(80);
B.send({ t: 'request', kind: 'draw' }); await wait(80);
A.send({ t: 'reply', accept: false }); await wait(80);
ok(A.s.status === 'playing' && !A.s.pending, '拒绝和棋后继续');

C.send({ t: 'chat', text: '好棋！' }); await wait(80);
ok(A.find((m) => m.t === 'chat' && m.text === '好棋！' && m.name === '丙' && m.seat === null), '观战者聊天，棋手能看到');

C.send({ t: 'sit', side: 'r' }); await wait(80);
ok(C.errs().includes('对局进行中，不能入座'), '对局中观战者不能入座');

// 掉线重连保座
const cidB = B.w.cid;
B.ws.close(); await wait(120);
ok(A.s.players.b && A.s.players.b.online === false, '黑方掉线，座位保留');
const B2 = client(); await join(B2, '乙', { cid: cidB });
ok(B2.s.you.seat === 'b' && B2.s.moves.length === 1 && B2.s.players.b.online, '黑方重连回到原座位，棋局还在');

// 五步杀局：红认输 -> 结束
A.send({ t: 'resign' }); await wait(100);
ok(C.s.status === 'over' && C.s.result.winner === 'b', '红方认输，黑胜');
A.send({ t: 'ready' }); await wait(80);
B2.send({ t: 'ready' }); await wait(120);
ok(A.s.you.seat === 'b' && B2.s.you.seat === 'r' && A.s.status === 'playing' && A.s.moves.length === 0, '双方再来一局，交换先后手');

// 绝杀判定：快速走一个“二将”局面不易构造，这里直接验证规则引擎
const fs = await import('node:fs');
const X = (() => { const module = { exports: {} }; new Function('module', fs.readFileSync(new URL('../public/xiangqi.js', import.meta.url), 'utf8'))(module); return module.exports; })();
const empty = () => Array.from({ length: 10 }, () => Array(9).fill(null));
const b = empty(); b[0][4] = 'bK'; b[9][5] = 'rK'; b[2][4] = 'rR'; b[1][3] = 'rR'; // 车杀 + 帅控肋道
ok(X.inCheck(b, 'b') && !X.hasLegalMove(b, 'b'), '规则：双车 + 将帅对面，黑方被绝杀');
const f = empty(); f[0][4] = 'bK'; f[9][4] = 'rK';
ok(X.inCheck(f, 'r'), '规则：将帅不能照面');

// 掉线超时判负
const cidA = A.w.cid;
A.ws.close(); await wait(900);
ok(C.s.status === 'over' && C.s.result.winner === 'r' && !C.s.players.b, '执黑的甲掉线超时，判负并让出座位');
C.send({ t: 'sit', side: 'b' }); await wait(120);
ok(C.s.you.seat === 'b' && C.s.status === 'playing', '观战者在空座入座，自动开新局');
ok(cidA && C.s.players.r.name === '乙', '座位信息正确');

const rooms = await fetch(`http://localhost:${PORT}/api/rooms`).then((r) => r.json());
ok(rooms.length === 1 && rooms[0].id === '测试' && rooms[0].status === 'playing', '房间列表接口');
const page = await fetch(`http://localhost:${PORT}/`).then((r) => r.text());
ok(page.includes('id="board"'), '服务器能托管页面');
const trav = await fetch(`http://localhost:${PORT}/..%2fserver.js`).then((r) => r.status);
ok(trav === 403 || trav === 404, '不能越权读取 public 以外的文件');

console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
srv.kill(); process.exit(fails ? 1 : 0);
