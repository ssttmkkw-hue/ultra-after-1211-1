/*
 * 中国象棋规则引擎（浏览器与 Node 共用）
 * 棋盘：10 行 × 9 列，board[row][col]
 *   row 0 为黑方底线（上方），row 9 为红方底线（下方）
 * 棋子用两字符表示：第一位阵营 r(红)/b(黑)，第二位兵种
 *   K 帅/将  A 仕/士  B 相/象  N 马  R 车  C 炮  P 兵/卒
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Xiangqi = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ROWS = 10;
  var COLS = 9;

  var PIECE_NAMES = {
    r: { K: '帅', A: '仕', B: '相', N: '马', R: '车', C: '炮', P: '兵' },
    b: { K: '将', A: '士', B: '象', N: '马', R: '车', C: '炮', P: '卒' }
  };
  var CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

  function other(side) { return side === 'r' ? 'b' : 'r'; }

  function initialBoard() {
    var b = [];
    for (var r = 0; r < ROWS; r++) {
      b.push([]);
      for (var c = 0; c < COLS; c++) b[r].push(null);
    }
    var back = ['R', 'N', 'B', 'A', 'K', 'A', 'B', 'N', 'R'];
    for (var i = 0; i < COLS; i++) {
      b[0][i] = 'b' + back[i];
      b[9][i] = 'r' + back[i];
    }
    b[2][1] = b[2][7] = 'bC';
    b[7][1] = b[7][7] = 'rC';
    [0, 2, 4, 6, 8].forEach(function (col) {
      b[3][col] = 'bP';
      b[6][col] = 'rP';
    });
    return b;
  }

  function cloneBoard(board) {
    return board.map(function (row) { return row.slice(); });
  }

  function inBoard(r, c) { return r >= 0 && r < ROWS && c >= 0 && c < COLS; }

  function inPalace(side, r, c) {
    if (c < 3 || c > 5) return false;
    return side === 'r' ? (r >= 7 && r <= 9) : (r >= 0 && r <= 2);
  }

  function onOwnHalf(side, r) { return side === 'r' ? r >= 5 : r <= 4; }

  /** 某棋子的伪合法走法（不考虑走后是否被将军） */
  function pseudoMoves(board, r, c) {
    var p = board[r][c];
    if (!p) return [];
    var side = p[0];
    var type = p[1];
    var moves = [];

    function tryAdd(tr, tc) {
      if (!inBoard(tr, tc)) return;
      var t = board[tr][tc];
      if (t && t[0] === side) return;
      moves.push([tr, tc]);
    }

    var orth = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    var diag = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

    switch (type) {
      case 'K':
        orth.forEach(function (d) {
          var tr = r + d[0], tc = c + d[1];
          if (inPalace(side, tr, tc)) tryAdd(tr, tc);
        });
        break;
      case 'A':
        diag.forEach(function (d) {
          var tr = r + d[0], tc = c + d[1];
          if (inPalace(side, tr, tc)) tryAdd(tr, tc);
        });
        break;
      case 'B':
        diag.forEach(function (d) {
          var tr = r + 2 * d[0], tc = c + 2 * d[1];
          if (!inBoard(tr, tc) || !onOwnHalf(side, tr)) return;
          if (board[r + d[0]][c + d[1]]) return; // 塞象眼
          tryAdd(tr, tc);
        });
        break;
      case 'N':
        orth.forEach(function (d) {
          var lr = r + d[0], lc = c + d[1];
          if (!inBoard(lr, lc) || board[lr][lc]) return; // 蹩马腿
          if (d[0] !== 0) {
            tryAdd(r + 2 * d[0], c + 1);
            tryAdd(r + 2 * d[0], c - 1);
          } else {
            tryAdd(r + 1, c + 2 * d[1]);
            tryAdd(r - 1, c + 2 * d[1]);
          }
        });
        break;
      case 'R':
        orth.forEach(function (d) {
          var tr = r + d[0], tc = c + d[1];
          while (inBoard(tr, tc)) {
            var t = board[tr][tc];
            if (!t) moves.push([tr, tc]);
            else {
              if (t[0] !== side) moves.push([tr, tc]);
              break;
            }
            tr += d[0]; tc += d[1];
          }
        });
        break;
      case 'C':
        orth.forEach(function (d) {
          var tr = r + d[0], tc = c + d[1];
          var jumped = false;
          while (inBoard(tr, tc)) {
            var t = board[tr][tc];
            if (!jumped) {
              if (!t) moves.push([tr, tc]);
              else jumped = true;
            } else if (t) {
              if (t[0] !== side) moves.push([tr, tc]);
              break;
            }
            tr += d[0]; tc += d[1];
          }
        });
        break;
      case 'P': {
        var fwd = side === 'r' ? -1 : 1;
        tryAdd(r + fwd, c);
        if (!onOwnHalf(side, r)) { // 过河后可横走
          tryAdd(r, c + 1);
          tryAdd(r, c - 1);
        }
        break;
      }
    }
    return moves;
  }

  function findKing(board, side) {
    var k = side + 'K';
    for (var r = 0; r < ROWS; r++) {
      for (var c = 3; c <= 5; c++) {
        if (board[r][c] === k) return [r, c];
      }
    }
    return null;
  }

  /** side 方是否正被将军（含将帅对面） */
  function inCheck(board, side) {
    var king = findKing(board, side);
    if (!king) return true;
    var enemy = other(side);
    // 将帅对面
    var ek = findKing(board, enemy);
    if (ek && ek[1] === king[1]) {
      var lo = Math.min(ek[0], king[0]) + 1, hi = Math.max(ek[0], king[0]);
      var blocked = false;
      for (var i = lo; i < hi; i++) {
        if (board[i][king[1]]) { blocked = true; break; }
      }
      if (!blocked) return true;
    }
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var p = board[r][c];
        if (!p || p[0] !== enemy || p[1] === 'K') continue;
        var ms = pseudoMoves(board, r, c);
        for (var j = 0; j < ms.length; j++) {
          if (ms[j][0] === king[0] && ms[j][1] === king[1]) return true;
        }
      }
    }
    return false;
  }

  function applyMove(board, from, to) {
    var nb = cloneBoard(board);
    nb[to[0]][to[1]] = nb[from[0]][from[1]];
    nb[from[0]][from[1]] = null;
    return nb;
  }

  /** 某个位置棋子的合法走法 */
  function legalMovesFrom(board, r, c) {
    var p = board[r][c];
    if (!p) return [];
    var side = p[0];
    return pseudoMoves(board, r, c).filter(function (to) {
      return !inCheck(applyMove(board, [r, c], to), side);
    });
  }

  /** side 方全部合法走法 [{from, to}] */
  function legalMoves(board, side) {
    var all = [];
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var p = board[r][c];
        if (!p || p[0] !== side) continue;
        legalMovesFrom(board, r, c).forEach(function (to) {
          all.push({ from: [r, c], to: to });
        });
      }
    }
    return all;
  }

  function hasLegalMove(board, side) {
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var p = board[r][c];
        if (p && p[0] === side && legalMovesFrom(board, r, c).length) return true;
      }
    }
    return false;
  }

  function isValidSquare(sq) {
    return Array.isArray(sq) && sq.length === 2 &&
      Number.isInteger(sq[0]) && Number.isInteger(sq[1]) && inBoard(sq[0], sq[1]);
  }

  function isLegalMove(board, side, from, to) {
    if (!isValidSquare(from) || !isValidSquare(to)) return false;
    var p = board[from[0]][from[1]];
    if (!p || p[0] !== side) return false;
    return legalMovesFrom(board, from[0], from[1]).some(function (m) {
      return m[0] === to[0] && m[1] === to[1];
    });
  }

  // ---------- 中文记谱 ----------
  function fileLabel(side, c) { return side === 'r' ? CN_NUM[8 - c] : String(c + 1); }
  function stepLabel(side, n) { return side === 'r' ? CN_NUM[n - 1] : String(n); }

  /** 在走子前调用，返回如“炮二平五”“马8进7” */
  function notation(board, from, to) {
    var p = board[from[0]][from[1]];
    var side = p[0], type = p[1];
    var name = PIECE_NAMES[side][type];
    var fwd = side === 'r' ? -1 : 1;

    var same = [];
    for (var r = 0; r < ROWS; r++) if (board[r][from[1]] === p) same.push(r);
    var head;
    if (same.length > 1 && type !== 'K' && type !== 'A' && type !== 'B') {
      same.sort(function (a, b) { return side === 'r' ? a - b : b - a; }); // 前者在前
      var idx = same.indexOf(from[0]);
      var label;
      if (same.length === 2) label = ['前', '后'][idx];
      else if (same.length === 3) label = ['前', '中', '后'][idx];
      else label = CN_NUM[idx];
      head = label + name;
    } else {
      head = name + fileLabel(side, from[1]);
    }

    var dr = to[0] - from[0];
    if (dr === 0) return head + '平' + fileLabel(side, to[1]);
    var action = dr * fwd > 0 ? '进' : '退';
    if (type === 'N' || type === 'B' || type === 'A') return head + action + fileLabel(side, to[1]);
    return head + action + stepLabel(side, Math.abs(dr));
  }

  return {
    ROWS: ROWS,
    COLS: COLS,
    PIECE_NAMES: PIECE_NAMES,
    other: other,
    initialBoard: initialBoard,
    cloneBoard: cloneBoard,
    pseudoMoves: pseudoMoves,
    inCheck: inCheck,
    applyMove: applyMove,
    legalMovesFrom: legalMovesFrom,
    legalMoves: legalMoves,
    hasLegalMove: hasLegalMove,
    isLegalMove: isLegalMove,
    isValidSquare: isValidSquare,
    findKing: findKing,
    notation: notation
  };
});
