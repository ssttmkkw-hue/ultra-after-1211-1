/* 中国象棋联机客户端 */
(function () {
  'use strict';
  var X = window.Xiangqi;
  var $ = function (id) { return document.getElementById(id); };
  var SIDE_NAME = { r: '红方', b: '黑方' };

  var store = {
    get: function (k, s) { try { return (s ? sessionStorage : localStorage).getItem(k) || ''; } catch (e) { return ''; } },
    set: function (k, v, s) { try { (s ? sessionStorage : localStorage).setItem(k, v); } catch (e) { /* 隐私模式 */ } },
    del: function (k, s) { try { (s ? sessionStorage : localStorage).removeItem(k); } catch (e) { /* */ } }
  };
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- 连接 ----------
  var ws = null;
  var online = false;
  var retry = 0;
  var joinMsg = null;   // 当前要进/已进的房间
  var inRoom = false;
  var S = null;         // 最新的房间快照
  var selected = null;  // [r, c]
  var targets = [];

  function connect() {
    var proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host + '/ws');
    setConn('连接中…', false);
    ws.onopen = function () {
      online = true; retry = 0;
      setConn('已连接', true);
      if (joinMsg) send(joinMsg); else send({ t: 'rooms' });
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (err) { return; }
      onMessage(m);
    };
    ws.onclose = function () {
      online = false;
      setConn('断线了，重连中…', false);
      setTimeout(connect, Math.min(5000, 500 * Math.pow(2, retry++)));
    };
  }
  function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function setConn(text, ok) {
    ['connState', 'gameConn'].forEach(function (id) {
      var el = $(id); el.textContent = text; el.classList.toggle('bad', !ok);
    });
  }

  function onMessage(m) {
    switch (m.t) {
      case 'rooms': renderRooms(m.rooms); break;
      case 'welcome':
        inRoom = true;
        joinMsg.cid = m.cid;
        store.set('xq.cid', m.cid, true);
        store.set('xq.active', m.room, true);
        $('roomName').textContent = m.room;
        history.replaceState(null, '', '?room=' + encodeURIComponent(m.room));
        $('chatLog').innerHTML = '';
        (m.history || []).forEach(addChat);
        showGame(true);
        break;
      case 'state': onState(m); break;
      case 'chat': addChat(m); break;
      case 'error':
        if (!inRoom || m.code === 'password') {
          $('joinErr').textContent = m.msg;
          joinMsg = null; inRoom = false;
          store.del('xq.active', true);
          showGame(false);
        } else toast(m.msg);
        break;
    }
  }

  // ---------- 大厅 ----------
  var form = $('joinForm');
  function field(n) { return form.elements.namedItem(n); }
  var params = new URLSearchParams(location.search);
  field('name').value = store.get('xq.name');
  field('password').value = store.get('xq.pw');
  field('room').value = params.get('room') || store.get('xq.room') || randomRoom();

  function randomRoom() { return String(Math.floor(1000 + Math.random() * 9000)); }
  $('randomRoom').onclick = function () { field('room').value = randomRoom(); };

  function join(watch, roomId) {
    var name = field('name').value.trim();
    var room = (roomId || field('room').value).trim();
    var pw = field('password').value;
    if (!name) { $('joinErr').textContent = '请填写昵称'; field('name').focus(); return; }
    if (!room) { $('joinErr').textContent = '请填写房间'; return; }
    $('joinErr').textContent = '';
    store.set('xq.name', name); store.set('xq.room', room); store.set('xq.pw', pw);
    var cid = store.get('xq.active', true) === room ? store.get('xq.cid', true) : '';
    joinMsg = { t: 'join', name: name, room: room, password: pw, watch: !!watch, cid: cid || undefined };
    if (online) send(joinMsg);
  }
  form.onsubmit = function (e) { e.preventDefault(); join(false); };
  $('watchBtn').onclick = function () { join(true); };

  function renderRooms(list) {
    var ul = $('roomList');
    if (!list.length) { ul.innerHTML = '<li class="empty">暂无房间，新建一个吧</li>'; return; }
    ul.innerHTML = list.map(function (r) {
      var st = r.status === 'playing' ? '<span class="tag playing">对局中</span>' : r.status === 'over' ? '<span class="tag">已结束</span>' : '<span class="tag">等待中</span>';
      var full = r.red && r.black;
      return '<li><div class="rinfo"><div class="rname">' + esc(r.id) + st + '</div>' +
        '<div class="rmeta">红：' + esc(r.red || '空') + ' · 黑：' + esc(r.black || '空') + ' · ' + r.people + ' 人</div></div>' +
        (full ? '' : '<button data-room="' + esc(r.id) + '" data-w="0">加入</button>') +
        '<button data-room="' + esc(r.id) + '" data-w="1">观战</button></li>';
    }).join('');
  }
  $('roomList').onclick = function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    field('room').value = b.dataset.room;
    join(b.dataset.w === '1', b.dataset.room);
  };

  function showGame(on) {
    $('lobby').classList.toggle('hidden', on);
    $('game').classList.toggle('hidden', !on);
    if (!on) { S = null; selected = null; history.replaceState(null, '', location.pathname); }
  }

  $('leaveBtn').onclick = function () {
    if (S && S.status === 'playing' && S.you.seat && !confirm('对局进行中，离开将判负，确定离开吗？')) return;
    send({ t: 'leave' });
    joinMsg = null; inRoom = false;
    store.del('xq.active', true);
    showGame(false);
  };
  $('inviteBtn').onclick = function () {
    var url = location.origin + location.pathname + '?room=' + encodeURIComponent(S ? S.room : '');
    var tip = field('password').value ? '（密码 ' + field('password').value + '）' : '';
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(function () { toast('邀请链接已复制' + tip); }, function () { prompt('复制这个链接发给朋友', url); });
    } else prompt('复制这个链接发给朋友' + tip, url);
  };

  // ---------- 棋盘 ----------
  var SVGNS = 'http://www.w3.org/2000/svg';
  var boardEl = $('board');
  var svg, layerMarks, layerPieces, layerHints;

  function el(tag, attrs, parent) {
    var n = document.createElementNS(SVGNS, tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function px(c) { return 50 + c * 100; }

  function buildBoard() {
    svg = el('svg', { viewBox: '-30 -30 960 1060' });
    var defs = el('defs', {}, svg);
    var g1 = el('radialGradient', { id: 'pcFill', cx: '40%', cy: '35%', r: '70%' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#fff6e0' }, g1);
    el('stop', { offset: '70%', 'stop-color': '#f1d6a3' }, g1);
    el('stop', { offset: '100%', 'stop-color': '#d8b277' }, g1);
    var f = el('filter', { id: 'shadow', x: '-30%', y: '-30%', width: '160%', height: '160%' }, defs);
    el('feDropShadow', { dx: '2', dy: '5', stdDeviation: '4', 'flood-color': '#3b2510', 'flood-opacity': '.45' }, f);

    var grid = el('g', { stroke: '#5b3a1e', 'stroke-width': 3, fill: 'none', 'stroke-linecap': 'square' }, svg);
    el('rect', { x: 38, y: 38, width: 824, height: 924, 'stroke-width': 7 }, grid);
    el('rect', { x: 50, y: 50, width: 800, height: 900 }, grid);
    for (var r = 1; r < 9; r++) el('line', { x1: 50, y1: px(r), x2: 850, y2: px(r) }, grid);
    for (var c = 1; c < 8; c++) {
      el('line', { x1: px(c), y1: 50, x2: px(c), y2: 450 }, grid);
      el('line', { x1: px(c), y1: 550, x2: px(c), y2: 950 }, grid);
    }
    [[0, 3, 2, 5], [0, 5, 2, 3], [7, 3, 9, 5], [7, 5, 9, 3]].forEach(function (d) {
      el('line', { x1: px(d[1]), y1: px(d[0]), x2: px(d[3]), y2: px(d[2]) }, grid);
    });
    // 炮位、兵位标记
    var marks = [[2, 1], [2, 7], [7, 1], [7, 7]];
    [0, 2, 4, 6, 8].forEach(function (cc) { marks.push([3, cc], [6, cc]); });
    marks.forEach(function (m) {
      var x = px(m[1]), y = px(m[0]), g = 8, l = 18;
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
        if ((m[1] === 0 && s[0] < 0) || (m[1] === 8 && s[0] > 0)) return;
        var ox = x + s[0] * g, oy = y + s[1] * g;
        el('polyline', { points: (ox + s[0] * l) + ',' + oy + ' ' + ox + ',' + oy + ' ' + ox + ',' + (oy + s[1] * l), 'stroke-width': 2.5 }, grid);
      });
    });
    var river = el('g', { fill: '#7a4a22', 'font-size': 56, 'font-family': 'STKaiti, KaiTi, "Kaiti SC", serif', 'text-anchor': 'middle', 'dominant-baseline': 'central', opacity: .8 }, svg);
    el('text', { x: 250, y: 500 }, river).textContent = '楚 河';
    el('text', { x: 650, y: 500 }, river).textContent = '漢 界';

    layerMarks = el('g', {}, svg);
    layerPieces = el('g', {}, svg);
    layerHints = el('g', {}, svg);
    boardEl.appendChild(svg);
    svg.addEventListener('click', onBoardClick);
  }

  function flipped() { return !!(S && S.you.seat === 'b'); }
  function toView(r, c) { return flipped() ? [9 - r, 8 - c] : [r, c]; }

  function onBoardClick(e) {
    if (!S || S.status !== 'playing') return;
    var rect = svg.getBoundingClientRect();
    var x = (e.clientX - rect.left) / rect.width * 960 - 30;
    var y = (e.clientY - rect.top) / rect.height * 1060 - 30;
    var vc = Math.round((x - 50) / 100), vr = Math.round((y - 50) / 100);
    if (vc < 0 || vc > 8 || vr < 0 || vr > 9) return;
    if (Math.hypot(x - px(vc), y - px(vr)) > 50) return;
    var rc = toView(vr, vc); // 翻转是自反的
    clickSquare(rc[0], rc[1]);
  }

  function myTurn() { return S && S.status === 'playing' && S.you.seat && S.turn === S.you.seat; }

  function clickSquare(r, c) {
    if (!myTurn()) return;
    var p = S.board[r][c];
    if (selected && targets.some(function (t) { return t[0] === r && t[1] === c; })) {
      send({ t: 'move', from: selected, to: [r, c] });
      selected = null; targets = [];
      drawBoard();
      return;
    }
    if (p && p[0] === S.you.seat) {
      if (selected && selected[0] === r && selected[1] === c) { selected = null; targets = []; }
      else { selected = [r, c]; targets = X.legalMovesFrom(S.board, r, c); sound('pick'); }
    } else { selected = null; targets = []; }
    drawBoard();
  }

  function corner(x, y, color, parent) {
    var g = el('g', { stroke: color, 'stroke-width': 5, fill: 'none' }, parent);
    var d = 46, l = 16;
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
      var ox = x + s[0] * d, oy = y + s[1] * d;
      el('polyline', { points: (ox - s[0] * l) + ',' + oy + ' ' + ox + ',' + oy + ' ' + ox + ',' + (oy - s[1] * l) }, g);
    });
  }

  function drawBoard() {
    if (!S) return;
    layerMarks.innerHTML = ''; layerPieces.innerHTML = ''; layerHints.innerHTML = '';
    boardEl.classList.toggle('my-turn', !!myTurn());
    if (S.lastMove) {
      [S.lastMove.from, S.lastMove.to].forEach(function (sq) {
        var v = toView(sq[0], sq[1]);
        corner(px(v[1]), px(v[0]), '#1f6fb2', layerMarks);
      });
      var vf = toView(S.lastMove.from[0], S.lastMove.from[1]);
      el('circle', { cx: px(vf[1]), cy: px(vf[0]), r: 10, fill: '#1f6fb2', opacity: .5 }, layerMarks);
    }
    var checkKing = S.check ? X.findKing(S.board, S.turn) : null;
    for (var r = 0; r < 10; r++) {
      for (var c = 0; c < 9; c++) {
        var p = S.board[r][c];
        if (!p) continue;
        var v = toView(r, c);
        var x = px(v[1]), y = px(v[0]);
        var isSel = selected && selected[0] === r && selected[1] === c;
        var g = el('g', { class: 'pc' + (S.you.seat === p[0] ? ' mine' : ''), transform: 'translate(' + x + ',' + (y - (isSel ? 6 : 0)) + ')', filter: 'url(#shadow)' }, layerPieces);
        var col = p[0] === 'r' ? '#b3261e' : '#1f1f1f';
        if (checkKing && checkKing[0] === r && checkKing[1] === c) {
          el('circle', { r: 50, fill: 'none', stroke: '#e53935', 'stroke-width': 6, class: 'pulse' }, g);
        }
        el('circle', { r: 44, fill: 'url(#pcFill)', stroke: isSel ? '#f2a20c' : '#8a5a2b', 'stroke-width': isSel ? 6 : 3 }, g);
        el('circle', { r: 37, fill: 'none', stroke: col, 'stroke-width': 2.5 }, g);
        var t = el('text', {
          'text-anchor': 'middle', 'dominant-baseline': 'central', y: 2, 'font-size': 46, fill: col, 'font-weight': 700,
          'font-family': 'STKaiti, KaiTi, "Kaiti SC", "LiSu", serif'
        }, g);
        t.textContent = X.PIECE_NAMES[p[0]][p[1]];
      }
    }
    targets.forEach(function (tg) {
      var v = toView(tg[0], tg[1]);
      var x = px(v[1]), y = px(v[0]);
      if (S.board[tg[0]][tg[1]]) {
        el('circle', { cx: x, cy: y, r: 47, fill: 'none', stroke: '#2e7d32', 'stroke-width': 6, opacity: .85, class: 'hit' }, layerHints);
      } else {
        el('circle', { cx: x, cy: y, r: 13, fill: '#2e7d32', opacity: .75, class: 'hit' }, layerHints);
      }
    });
    var banner = boardEl.querySelector('.over-banner');
    if (S.status === 'over' && S.result) {
      if (!banner) { banner = document.createElement('div'); banner.className = 'over-banner'; boardEl.appendChild(banner); }
      banner.innerHTML = resultText() + '<small>' + esc(S.result.reason) + '</small>';
    } else if (banner) banner.remove();
  }

  function resultText() {
    var res = S.result;
    if (!res.winner) return '和棋';
    if (S.you.seat) return res.winner === S.you.seat ? '你赢了！' : '你输了';
    return SIDE_NAME[res.winner] + '胜';
  }

  // ---------- 状态 ----------
  function onState(m) {
    var prev = S;
    S = m;
    store.set('xq.seated', S.you.seat ? '1' : '', true);
    // 选中的棋子失效时清掉
    if (selected) {
      var p = S.board[selected[0]][selected[1]];
      if (!myTurn() || !p || p[0] !== S.you.seat) { selected = null; targets = []; }
      else targets = X.legalMovesFrom(S.board, selected[0], selected[1]);
    }
    if (prev && prev.room === S.room && S.moves.length > prev.moves.length) {
      var lm = S.lastMove;
      var captured = lm && prev.board[lm.to[0]][lm.to[1]];
      sound(S.status === 'over' ? 'over' : S.check ? 'check' : captured ? 'capture' : 'move');
      if (S.check && S.status === 'playing') toast('将军！');
    } else if (prev && prev.status !== 'over' && S.status === 'over') sound('over');
    drawBoard();
    renderPanel();
  }

  function renderPanel() {
    var me = S.you.seat;
    var bottom = me || 'r', top = X.other(bottom);
    renderBar($('barTop'), top);
    renderBar($('barBottom'), bottom);

    var st = $('status');
    st.classList.toggle('check', !!S.check);
    if (S.status === 'waiting') st.textContent = '等待另一位棋手入座…';
    else if (S.status === 'over') st.textContent = '对局结束：' + resultText() + (S.result.reason ? '（' + S.result.reason + '）' : '');
    else if (me) st.innerHTML = (S.turn === me ? '<span class="you">轮到你走棋</span>' : '等待对方走棋') + (S.check ? ' · 将军！' : '');
    else st.textContent = SIDE_NAME[S.turn] + '走棋' + (S.check ? ' · 将军！' : '');

    // 请求
    var pd = $('pending');
    var p = S.pending;
    if (!p) pd.classList.add('hidden');
    else {
      pd.classList.remove('hidden');
      var what = p.kind === 'undo' ? '悔棋' : '和棋';
      if (me && p.from !== me) {
        pd.innerHTML = '<div>对方请求' + what + '，是否同意？</div><div class="row"><button class="primary" data-a="yes">同意</button><button data-a="no">拒绝</button></div>';
      } else if (me) {
        pd.innerHTML = '<div>已请求' + what + '，等待对方回应…</div><div class="row"><button data-a="cancel">撤回</button></div>';
      } else {
        pd.innerHTML = '<div>' + SIDE_NAME[p.from] + '请求' + what + '，等待回应…</div>';
      }
    }

    // 操作按钮
    var acts = [];
    if (me) {
      if (S.status === 'playing') {
        acts.push(['undo', '悔棋', !!p || !S.moves.length]);
        acts.push(['draw', '求和', !!p]);
        acts.push(['resign', '认输', false]);
      } else if (S.status === 'over') {
        var rd = S.players[me] && S.players[me].ready;
        var both = S.players.r && S.players.b;
        acts.push(['ready', rd ? '已准备，等待对方' : '再来一局（交换先后）', rd || !both]);
        acts.push(['stand', '离座观战', false]);
      } else acts.push(['stand', '离座观战', false]);
    }
    $('actions').innerHTML = acts.map(function (a) {
      return '<button data-act="' + a[0] + '"' + (a[2] ? ' disabled' : '') + (a[0] === 'ready' ? ' class="primary"' : '') + '>' + a[1] + '</button>';
    }).join('');

    // 棋谱
    var html = '';
    for (var i = 0; i < S.moves.length; i += 2) {
      var last = S.moves.length - 1;
      html += '<li class="no">' + (i / 2 + 1) + '.</li>' +
        '<li class="r' + (i === last ? ' last' : '') + '">' + esc(S.moves[i]) + '</li>' +
        '<li class="' + (i + 1 === last ? 'last' : '') + '">' + esc(S.moves[i + 1] || '') + '</li>';
    }
    var mv = $('moves');
    mv.innerHTML = html;
    mv.scrollTop = mv.scrollHeight;

    // 观战
    $('specCount').textContent = S.spectators.length ? '（' + S.spectators.length + '）' : '';
    $('specs').innerHTML = S.spectators.length
      ? S.spectators.map(function (s) { return '<span' + (s.online ? '' : ' class="off"') + '>' + esc(s.name) + '</span>'; }).join('')
      : '<span class="none">暂无观战</span>';
  }

  function renderBar(bar, side) {
    var info = S.players[side];
    var active = S.status === 'playing' && S.turn === side;
    bar.classList.toggle('active', active);
    var dot = '<span class="dot ' + side + '">' + (side === 'r' ? '帅' : '将') + '</span>';
    if (!info) {
      var canSit = !S.you.seat && S.status !== 'playing';
      bar.innerHTML = dot + '<span class="pname" style="opacity:.6">' + SIDE_NAME[side] + '：空座</span>' +
        (canSit ? '<button data-sit="' + side + '">入座</button>' : '');
      return;
    }
    var badges = '';
    if (!info.online) badges += '<span class="badge off">掉线</span>';
    if (S.status === 'over' && info.ready) badges += '<span class="badge ok">已准备</span>';
    if (active) badges += '<span class="badge">思考中</span>';
    bar.innerHTML = dot + '<span class="pname">' + esc(info.name) + (S.you.seat === side ? '<span class="me">（你）</span>' : '') + '</span>' + badges;
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b || !S) return;
    if (b.dataset.sit) return send({ t: 'sit', side: b.dataset.sit });
    var a = b.dataset.act;
    if (a === 'undo' || a === 'draw') send({ t: 'request', kind: a });
    else if (a === 'resign') { if (confirm('确定认输吗？')) send({ t: 'resign' }); }
    else if (a === 'ready') send({ t: 'ready' });
    else if (a === 'stand') send({ t: 'stand' });
    var r = b.dataset.a;
    if (r === 'yes') send({ t: 'reply', accept: true });
    else if (r === 'no') send({ t: 'reply', accept: false });
    else if (r === 'cancel') send({ t: 'cancel' });
  });

  // ---------- 聊天 ----------
  function addChat(c) {
    var log = $('chatLog');
    var d = document.createElement('div');
    if (c.sys) { d.className = 'sys'; d.textContent = c.text; }
    else {
      var cls = c.seat || 'w';
      var tag = c.seat ? (c.seat === 'r' ? '[红]' : '[黑]') : '[观]';
      d.innerHTML = '<b class="' + cls + '">' + tag + esc(c.name) + '：</b>' + esc(c.text);
    }
    log.appendChild(d);
    while (log.children.length > 80) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  $('chatForm').onsubmit = function (e) {
    e.preventDefault();
    var t = $('chatInput').value.trim();
    if (t) send({ t: 'chat', text: t });
    $('chatInput').value = '';
  };

  // ---------- 提示 & 声音 ----------
  var toastTimer = 0;
  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 1800);
  }

  var actx = null;
  function sound(kind) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      var now = actx.currentTime;
      var tones = {
        pick: [[900, 0.03, 0.05]],
        move: [[220, 0.08, 0.25]],
        capture: [[180, 0.1, 0.3], [120, 0.12, 0.25]],
        check: [[660, 0.12, 0.2], [880, 0.18, 0.2]],
        over: [[523, 0.15, 0.2], [659, 0.15, 0.2], [784, 0.3, 0.2]]
      }[kind] || [];
      var t0 = now;
      tones.forEach(function (tn) {
        var o = actx.createOscillator(), g = actx.createGain();
        o.type = kind === 'move' || kind === 'capture' ? 'triangle' : 'sine';
        o.frequency.value = tn[0];
        g.gain.setValueAtTime(tn[2], t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + tn[1]);
        o.connect(g); g.connect(actx.destination);
        o.start(t0); o.stop(t0 + tn[1] + 0.02);
        t0 += tn[1] * 0.8;
      });
    } catch (e) { /* 没有声音也能下 */ }
  }

  // ---------- 启动 ----------
  buildBoard();
  // 刷新页面时自动回到刚才的房间（同一标签页）
  var active = store.get('xq.active', true);
  if (active && field('name').value) {
    field('room').value = active;
    join(!store.get('xq.seated', true), active);
  }
  connect();
})();
