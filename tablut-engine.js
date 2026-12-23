(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TablutEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Constants matching Mount & Blade II: Bannerlord SandBox.BoardGames.BoardGameTablut
  const SIZE = 9;
  const CELLS = 81;
  const THRONE_X = 4;
  const THRONE_Y = 4;
  const THRONE = THRONE_Y * SIZE + THRONE_X; // 40

  const EMPTY = 0;
  const BLACK = 1; // Attacker (16 pieces, ALWAYS moves first)
  const WHITE = 2; // Defender soldier (8 pieces)
  const KING = 3;  // Defender king (1 piece)

  const SIDE_BLACK = 1;
  const SIDE_WHITE = 2;

  const INF = 1000000;
  const MATE_SCORE = 900000;

  // Move encoding: from (0..80) | (to << 7) | (capturedCount << 14)
  // For exact undo, we keep a stack of captured squares & pieces per ply.
  const DIRS_X = [-1, 1, 0, 0];
  const DIRS_Y = [0, 0, -1, 1];
  const DIR_DELTAS = [-1, 1, -SIZE, SIZE];

  const INITIAL_BLACK = [
    [3, 0], [4, 0], [5, 0], [4, 1],
    [0, 3], [0, 4], [0, 5], [1, 4],
    [8, 3], [8, 4], [8, 5], [7, 4],
    [3, 8], [4, 8], [5, 8], [4, 7]
  ];
  const INITIAL_WHITE = [
    [4, 3], [4, 2], [5, 4], [6, 4],
    [3, 4], [2, 4], [4, 5], [4, 6]
  ];

  // Fast deterministic PRNG (Mulberry32) for Zobrist keys
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
  }

  // Zobrist tables (two 32-bit halves per entry for fast zero-BigInt collision-resistant hashing)
  const rng = mulberry32(0x20261223);
  const Z_PIECE_HI = new Int32Array(4 * CELLS);
  const Z_PIECE_LO = new Int32Array(4 * CELLS);
  for (let p = 1; p < 4; p++) {
    for (let i = 0; i < CELLS; i++) {
      Z_PIECE_HI[p * CELLS + i] = rng() | 0;
      Z_PIECE_LO[p * CELLS + i] = rng() | 0;
    }
  }
  const Z_TURN_HI = rng() | 0;
  const Z_TURN_LO = rng() | 0;

  // Precomputed edge lookup
  const IS_EDGE = new Uint8Array(CELLS);
  const DIST_TO_EDGE = new Uint8Array(CELLS);
  const IS_CORNER_ADJ = new Uint8Array(CELLS);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const idx = y * SIZE + x;
      const d = Math.min(x, 8 - x, y, 8 - y);
      DIST_TO_EDGE[idx] = d;
      IS_EDGE[idx] = d === 0 ? 1 : 0;
      IS_CORNER_ADJ[idx] = (x === 1 || x === 7) && (y === 1 || y === 7) ? 1 : 0;
    }
  }

  // Positional tables (mild guidance for strategic control)
  // For Black: prefers forming outer rings / diamond blocking files (rows/cols 1,2,6,7)
  // and controlling lanes near king escape routes without getting picked off.
  const BLACK_PST = new Int16Array([
      0,  14,  10,   4,   2,   4,  10,  14,   0,
     14,  28,  18,   8,   6,   8,  18,  28,  14,
     10,  18,  22,  14,  10,  14,  22,  18,  10,
      4,   8,  14,  10,   4,  10,  14,   8,   4,
      2,   6,  10,   4,   0,   4,  10,   6,   2,
      4,   8,  14,  10,   4,  10,  14,   8,   4,
     10,  18,  22,  14,  10,  14,  22,  18,  10,
     14,  28,  18,   8,   6,   8,  18,  28,  14,
      0,  14,  10,   4,   2,   4,  10,  14,   0
  ]);

  // For White guards: likes supporting center, controlling rows/cols 2,6 and protecting king flanks
  const WHITE_PST = new Int16Array([
     -6,   0,   2,   0,  -4,   0,   2,   0,  -6,
      0,   6,   8,   4,   2,   4,   8,   6,   0,
      2,   8,  14,  10,   8,  10,  14,   8,   2,
      0,   4,  10,  12,   6,  12,  10,   4,   0,
     -4,   2,   8,   6,   0,   6,   8,   2,  -4,
      0,   4,  10,  12,   6,  12,  10,   4,   0,
      2,   8,  14,  10,   8,  10,  14,   8,   2,
      0,   6,   8,   4,   2,   4,   8,   6,   0,
     -6,   0,   2,   0,  -4,   0,   2,   0,  -6
  ]);

  // King PST: prefers being off the throne on open rows/cols near the edge (but penalized if trapped)
  const KING_PST = new Int16Array([
    1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000,
    1000,   75,   70,   55,   45,   55,   70,   75, 1000,
    1000,   70,   55,   35,   25,   35,   55,   70, 1000,
    1000,   55,   35,   15,    5,   15,   35,   55, 1000,
    1000,   45,   25,    5,  -10,    5,   25,   45, 1000,
    1000,   55,   35,   15,    5,   15,   35,   55, 1000,
    1000,   70,   55,   35,   25,   35,   55,   70, 1000,
    1000,   75,   70,   55,   45,   55,   70,   75, 1000,
    1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000
  ]);

  function isBlackPiece(p) {
    return p === BLACK;
  }

  function isWhitePiece(p) {
    return p === WHITE || p === KING;
  }

  function isSameSide(a, b) {
    if (a === BLACK) return b === BLACK;
    if (a === WHITE || a === KING) return b === WHITE || b === KING;
    return false;
  }

  function isEnemySide(me, other) {
    if (other === EMPTY) return false;
    if (me === BLACK) return other === WHITE || other === KING;
    return other === BLACK;
  }

  function sideOfPiece(p) {
    if (p === BLACK) return SIDE_BLACK;
    if (p === WHITE || p === KING) return SIDE_WHITE;
    return 0;
  }

  function opponentOf(side) {
    return side === SIDE_BLACK ? SIDE_WHITE : SIDE_BLACK;
  }

  function coordToIndex(x, y) {
    return y * SIZE + x;
  }

  function indexToXY(idx) {
    return { x: idx % SIZE, y: (idx / SIZE) | 0 };
  }

  function indexToAlg(idx) {
    const x = idx % SIZE;
    const y = (idx / SIZE) | 0;
    return String.fromCharCode(65 + x) + (y + 1);
  }

  function moveToAlg(from, to) {
    return indexToAlg(from) + ' → ' + indexToAlg(to);
  }

  function createInitialBoard() {
    const board = new Uint8Array(CELLS);
    for (let i = 0; i < INITIAL_BLACK.length; i++) {
      board[INITIAL_BLACK[i][1] * SIZE + INITIAL_BLACK[i][0]] = BLACK;
    }
    for (let i = 0; i < INITIAL_WHITE.length; i++) {
      board[INITIAL_WHITE[i][1] * SIZE + INITIAL_WHITE[i][0]] = WHITE;
    }
    board[THRONE] = KING;
    return board;
  }

  function computeHash(board, turn) {
    let hi = 0;
    let lo = 0;
    for (let i = 0; i < CELLS; i++) {
      const p = board[i];
      if (p !== EMPTY) {
        hi ^= Z_PIECE_HI[p * CELLS + i];
        lo ^= Z_PIECE_LO[p * CELLS + i];
      }
    }
    if (turn === SIDE_WHITE) {
      hi ^= Z_TURN_HI;
      lo ^= Z_TURN_LO;
    }
    return { hi, lo };
  }

  function createPosition(board, turn) {
    const b = board ? new Uint8Array(board) : createInitialBoard();
    const t = turn || SIDE_BLACK;
    let kingIdx = -1;
    let blackCount = 0;
    let whiteCount = 0;
    for (let i = 0; i < CELLS; i++) {
      const p = b[i];
      if (p === BLACK) blackCount++;
      else if (p === WHITE) whiteCount++;
      else if (p === KING) kingIdx = i;
    }
    const h = computeHash(b, t);
    return {
      board: b,
      turn: t,
      kingIdx,
      blackCount,
      whiteCount,
      hashHi: h.hi,
      hashLo: h.lo
    };
  }

  function clonePosition(pos) {
    return {
      board: new Uint8Array(pos.board),
      turn: pos.turn,
      kingIdx: pos.kingIdx,
      blackCount: pos.blackCount,
      whiteCount: pos.whiteCount,
      hashHi: pos.hashHi,
      hashLo: pos.hashLo
    };
  }

  function positionToString(pos) {
    let s = pos.turn === SIDE_BLACK ? 'B:' : 'W:';
    for (let i = 0; i < CELLS; i++) {
      s += pos.board[i];
    }
    return s;
  }

  function parsePositionString(str) {
    const clean = str.trim();
    const parts = clean.split(':');
    if (parts.length !== 2 || parts[1].length !== CELLS) return null;
    const turn = parts[0].toUpperCase() === 'W' ? SIDE_WHITE : SIDE_BLACK;
    const board = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      const v = parts[1].charCodeAt(i) - 48;
      if (v < 0 || v > 3) return null;
      board[i] = v;
    }
    return createPosition(board, turn);
  }

  // Exact Bannerlord rule: Check if a single piece has at least one adjacent legal tile
  function pieceHasMove(board, idx) {
    const x = idx % SIZE;
    const y = (idx / SIZE) | 0;
    if (x > 0 && board[idx - 1] === EMPTY && idx - 1 !== THRONE) return true;
    if (x < 8 && board[idx + 1] === EMPTY && idx + 1 !== THRONE) return true;
    if (y > 0 && board[idx - SIZE] === EMPTY && idx - SIZE !== THRONE) return true;
    if (y < 8 && board[idx + SIZE] === EMPTY && idx + SIZE !== THRONE) return true;
    return false;
  }

  function hasAnyLegalMove(pos, side) {
    const board = pos.board;
    if (side === SIDE_BLACK) {
      for (let i = 0; i < CELLS; i++) {
        if (board[i] === BLACK && pieceHasMove(board, i)) return true;
      }
      return false;
    } else {
      for (let i = 0; i < CELLS; i++) {
        const p = board[i];
        if ((p === WHITE || p === KING) && pieceHasMove(board, i)) return true;
      }
      return false;
    }
  }

  // Check terminal winner BEFORE the side-to-move plays:
  // Returns 0 (in progress), SIDE_BLACK (Black won), SIDE_WHITE (White won)
  function getWinner(pos) {
    if (pos.kingIdx === -1) return SIDE_BLACK;
    if (IS_EDGE[pos.kingIdx]) return SIDE_WHITE;
    if (!hasAnyLegalMove(pos, pos.turn)) return opponentOf(pos.turn);
    return 0;
  }

  // Exact Bannerlord capture helper on landing tile `to` (already moved `mover` to `to`)
  // Returns array of captured { idx, piece }
  function applyCaptures(pos, to, mover) {
    const board = pos.board;
    const x = to % SIZE;
    const y = (to / SIZE) | 0;
    const captured = [];

    // Left
    if (x > 1) {
      const vIdx = to - 1;
      const hIdx = to - 2;
      const vp = board[vIdx];
      if (isEnemySide(mover, vp)) {
        const hp = board[hIdx];
        if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
          captured.push({ idx: vIdx, piece: vp });
          board[vIdx] = EMPTY;
        }
      }
    }
    // Right
    if (x < 7) {
      const vIdx = to + 1;
      const hIdx = to + 2;
      const vp = board[vIdx];
      if (isEnemySide(mover, vp)) {
        const hp = board[hIdx];
        if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
          captured.push({ idx: vIdx, piece: vp });
          board[vIdx] = EMPTY;
        }
      }
    }
    // Up
    if (y > 1) {
      const vIdx = to - SIZE;
      const hIdx = to - SIZE * 2;
      const vp = board[vIdx];
      if (isEnemySide(mover, vp)) {
        const hp = board[hIdx];
        if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
          captured.push({ idx: vIdx, piece: vp });
          board[vIdx] = EMPTY;
        }
      }
    }
    // Down
    if (y < 7) {
      const vIdx = to + SIZE;
      const hIdx = to + SIZE * 2;
      const vp = board[vIdx];
      if (isEnemySide(mover, vp)) {
        const hp = board[hIdx];
        if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
          captured.push({ idx: vIdx, piece: vp });
          board[vIdx] = EMPTY;
        }
      }
    }

    for (let i = 0; i < captured.length; i++) {
      const c = captured[i];
      pos.hashHi ^= Z_PIECE_HI[c.piece * CELLS + c.idx];
      pos.hashLo ^= Z_PIECE_LO[c.piece * CELLS + c.idx];
      if (c.piece === BLACK) pos.blackCount--;
      else if (c.piece === WHITE) pos.whiteCount--;
      else if (c.piece === KING) pos.kingIdx = -1;
    }

    return captured;
  }

  // Immutable-style move helper for UI/external callers
  function makeMoveCopy(pos, from, to) {
    const next = clonePosition(pos);
    const mover = next.board[from];
    next.board[from] = EMPTY;
    next.board[to] = mover;
    next.hashHi ^= Z_PIECE_HI[mover * CELLS + from] ^ Z_PIECE_HI[mover * CELLS + to];
    next.hashLo ^= Z_PIECE_LO[mover * CELLS + from] ^ Z_PIECE_LO[mover * CELLS + to];
    if (mover === KING) next.kingIdx = to;
    const captured = applyCaptures(next, to, mover);
    next.turn = opponentOf(next.turn);
    next.hashHi ^= Z_TURN_HI;
    next.hashLo ^= Z_TURN_LO;
    return { position: next, captured, winner: getWinner(next) };
  }

  function isLegalMove(pos, from, to) {
    if (from < 0 || from >= CELLS || to < 0 || to >= CELLS || from === to) return false;
    const board = pos.board;
    const mover = board[from];
    if (sideOfPiece(mover) !== pos.turn) return false;
    if (board[to] !== EMPTY || to === THRONE) return false;
    const fx = from % SIZE, fy = (from / SIZE) | 0;
    const tx = to % SIZE, ty = (to / SIZE) | 0;
    if (fx !== tx && fy !== ty) return false;
    const dx = tx > fx ? 1 : tx < fx ? -1 : 0;
    const dy = ty > fy ? 1 : ty < fy ? -1 : 0;
    let cx = fx + dx, cy = fy + dy;
    while (cx !== tx || cy !== ty) {
      const idx = cy * SIZE + cx;
      if (board[idx] !== EMPTY || idx === THRONE) return false;
      cx += dx;
      cy += dy;
    }
    return true;
  }

  function getLegalDestinations(pos, from) {
    const res = [];
    const board = pos.board;
    const mover = board[from];
    if (sideOfPiece(mover) !== pos.turn) return res;
    const fx = from % SIZE, fy = (from / SIZE) | 0;
    // Left
    for (let x = fx - 1; x >= 0; x--) {
      const idx = fy * SIZE + x;
      if (board[idx] !== EMPTY || idx === THRONE) break;
      res.push(idx);
    }
    // Right
    for (let x = fx + 1; x < SIZE; x++) {
      const idx = fy * SIZE + x;
      if (board[idx] !== EMPTY || idx === THRONE) break;
      res.push(idx);
    }
    // Up
    for (let y = fy - 1; y >= 0; y--) {
      const idx = y * SIZE + fx;
      if (board[idx] !== EMPTY || idx === THRONE) break;
      res.push(idx);
    }
    // Down
    for (let y = fy + 1; y < SIZE; y++) {
      const idx = y * SIZE + fx;
      if (board[idx] !== EMPTY || idx === THRONE) break;
      res.push(idx);
    }
    return res;
  }

  function getAllLegalMoves(pos, side) {
    const s = side || pos.turn;
    const board = pos.board;
    const moves = [];
    for (let i = 0; i < CELLS; i++) {
      const p = board[i];
      if (sideOfPiece(p) !== s) continue;
      const fx = i % SIZE, fy = (i / SIZE) | 0;
      for (let x = fx - 1; x >= 0; x--) {
        const idx = fy * SIZE + x;
        if (board[idx] !== EMPTY || idx === THRONE) break;
        moves.push({ from: i, to: idx });
      }
      for (let x = fx + 1; x < SIZE; x++) {
        const idx = fy * SIZE + x;
        if (board[idx] !== EMPTY || idx === THRONE) break;
        moves.push({ from: i, to: idx });
      }
      for (let y = fy - 1; y >= 0; y--) {
        const idx = y * SIZE + fx;
        if (board[idx] !== EMPTY || idx === THRONE) break;
        moves.push({ from: i, to: idx });
      }
      for (let y = fy + 1; y < SIZE; y++) {
        const idx = y * SIZE + fx;
        if (board[idx] !== EMPTY || idx === THRONE) break;
        moves.push({ from: i, to: idx });
      }
    }
    return moves;
  }

  // Exact tactical helper: count how many distinct orthogonal edge escape lines the King has RIGHT NOW
  // (0, 1, 2, 3, or 4). If >= 1 and it's White's turn, White wins immediately!
  // If >= 2 and it's Black's turn (and Black can't capture the king or block both), White wins next move!
  function getKingEscapeRays(board, kingIdx) {
    if (kingIdx < 0) return [];
    const kx = kingIdx % SIZE;
    const ky = (kingIdx / SIZE) | 0;
    const rays = [];

    // Left
    let clear = true;
    for (let x = kx - 1; x >= 0; x--) {
      const idx = ky * SIZE + x;
      if (board[idx] !== EMPTY || idx === THRONE) { clear = false; break; }
    }
    if (clear && kx > 0) rays.push(ky * SIZE);

    // Right
    clear = true;
    for (let x = kx + 1; x < SIZE; x++) {
      const idx = ky * SIZE + x;
      if (board[idx] !== EMPTY || idx === THRONE) { clear = false; break; }
    }
    if (clear && kx < 8) rays.push(ky * SIZE + 8);

    // Up
    clear = true;
    for (let y = ky - 1; y >= 0; y--) {
      const idx = y * SIZE + kx;
      if (board[idx] !== EMPTY || idx === THRONE) { clear = false; break; }
    }
    if (clear && ky > 0) rays.push(kx);

    // Down
    clear = true;
    for (let y = ky + 1; y < SIZE; y++) {
      const idx = y * SIZE + kx;
      if (board[idx] !== EMPTY || idx === THRONE) { clear = false; break; }
    }
    if (clear && ky < 8) rays.push(8 * SIZE + kx);

    return rays;
  }

  function countKingEscapeRays(board, kingIdx) {
    if (kingIdx < 0) return 0;
    const kx = kingIdx % SIZE;
    const ky = (kingIdx / SIZE) | 0;
    let count = 0;

    if (kx > 0) {
      let ok = true;
      for (let x = kx - 1; x >= 0; x--) {
        const idx = ky * SIZE + x;
        if (board[idx] !== EMPTY || idx === THRONE) { ok = false; break; }
      }
      if (ok) count++;
    }
    if (kx < 8) {
      let ok = true;
      for (let x = kx + 1; x < SIZE; x++) {
        const idx = ky * SIZE + x;
        if (board[idx] !== EMPTY || idx === THRONE) { ok = false; break; }
      }
      if (ok) count++;
    }
    if (ky > 0) {
      let ok = true;
      for (let y = ky - 1; y >= 0; y--) {
        const idx = y * SIZE + kx;
        if (board[idx] !== EMPTY || idx === THRONE) { ok = false; break; }
      }
      if (ok) count++;
    }
    if (ky < 8) {
      let ok = true;
      for (let y = ky + 1; y < SIZE; y++) {
        const idx = y * SIZE + kx;
        if (board[idx] !== EMPTY || idx === THRONE) { ok = false; break; }
      }
      if (ok) count++;
    }
    return count;
  }

  // Exact check: can Black capture the King on `kingIdx` in 1 move?
  // (Bug-free unlike Bannerlord's GetWinningMoveIfPresent!)
  function canBlackSlideTo(board, targetIdx) {
    if (board[targetIdx] !== EMPTY || targetIdx === THRONE) return -1;
    const tx = targetIdx % SIZE;
    const ty = (targetIdx / SIZE) | 0;
    for (let x = tx - 1; x >= 0; x--) {
      const idx = ty * SIZE + x;
      if (idx === THRONE) break;
      const p = board[idx];
      if (p !== EMPTY) { if (p === BLACK) return idx; break; }
    }
    for (let x = tx + 1; x < SIZE; x++) {
      const idx = ty * SIZE + x;
      if (idx === THRONE) break;
      const p = board[idx];
      if (p !== EMPTY) { if (p === BLACK) return idx; break; }
    }
    for (let y = ty - 1; y >= 0; y--) {
      const idx = y * SIZE + tx;
      if (idx === THRONE) break;
      const p = board[idx];
      if (p !== EMPTY) { if (p === BLACK) return idx; break; }
    }
    for (let y = ty + 1; y < SIZE; y++) {
      const idx = y * SIZE + tx;
      if (idx === THRONE) break;
      const p = board[idx];
      if (p !== EMPTY) { if (p === BLACK) return idx; break; }
    }
    return -1;
  }

  function findKingCaptureInOne(board, kingIdx) {
    if (kingIdx < 0 || kingIdx === THRONE) return null;
    const kx = kingIdx % SIZE;
    const ky = (kingIdx / SIZE) | 0;

    // Horizontal capture: need (kx-1, ky) and (kx+1, ky) in bounds
    if (kx > 0 && kx < 8) {
      const l = kingIdx - 1;
      const r = kingIdx + 1;
      const lp = board[l];
      const rp = board[r];
      if (lp === EMPTY && l !== THRONE && (rp === BLACK || (rp === EMPTY && r === THRONE))) {
        const from = canBlackSlideTo(board, l);
        if (from !== -1) return { from, to: l };
      }
      if (rp === EMPTY && r !== THRONE && (lp === BLACK || (lp === EMPTY && l === THRONE))) {
        const from = canBlackSlideTo(board, r);
        if (from !== -1) return { from, to: r };
      }
    }
    // Vertical capture: need (kx, ky-1) and (kx, ky+1) in bounds
    if (ky > 0 && ky < 8) {
      const u = kingIdx - SIZE;
      const d = kingIdx + SIZE;
      const up = board[u];
      const dp = board[d];
      if (up === EMPTY && u !== THRONE && (dp === BLACK || (dp === EMPTY && d === THRONE))) {
        const from = canBlackSlideTo(board, u);
        if (from !== -1) return { from, to: u };
      }
      if (dp === EMPTY && d !== THRONE && (up === BLACK || (up === EMPTY && u === THRONE))) {
        const from = canBlackSlideTo(board, d);
        if (from !== -1) return { from, to: d };
      }
    }
    return null;
  }

  function findImmediateWin(pos) {
    if (pos.turn === SIDE_WHITE) {
      const rays = getKingEscapeRays(pos.board, pos.kingIdx);
      if (rays.length > 0) return { from: pos.kingIdx, to: rays[0] };
    } else {
      return findKingCaptureInOne(pos.board, pos.kingIdx);
    }
    return null;
  }

  // Evaluation function from the perspective of `pos.turn` (positive = side to move is better)
  // Internally computes whiteScore (positive = White/Defender advantage, negative = Black/Attacker advantage)
  function evaluate(pos) {
    const board = pos.board;
    const k = pos.kingIdx;
    if (k === -1) return pos.turn === SIDE_BLACK ? MATE_SCORE : -MATE_SCORE;
    if (IS_EDGE[k]) return pos.turn === SIDE_WHITE ? MATE_SCORE : -MATE_SCORE;

    // 1. Material (8 White guards vs 16 Black attackers -> roughly 2:1 balance)
    let score = pos.whiteCount * 220 - pos.blackCount * 125;

    // 2. Positional tables + King evaluation
    const kx = k % SIZE;
    const ky = (k / SIZE) | 0;
    score += KING_PST[k];

    let blackMobility = 0;
    let whiteMobility = 0;
    let blackNearKing = 0;
    let whiteNearKing = 0;

    // Count tactical king-escape lines and king mobility
    let kingSpace = 0;
    let openEscapeRays = 0;
    for (let d = 0; d < 4; d++) {
      let cx = kx + DIRS_X[d];
      let cy = ky + DIRS_Y[d];
      let clear = true;
      while (cx >= 0 && cx < SIZE && cy >= 0 && cy < SIZE) {
        const idx = cy * SIZE + cx;
        if (board[idx] !== EMPTY || idx === THRONE) { clear = false; break; }
        kingSpace++;
        cx += DIRS_X[d];
        cy += DIRS_Y[d];
      }
      if (clear && (cx < 0 || cx >= SIZE || cy < 0 || cy >= SIZE)) {
        openEscapeRays++;
      }
    }

    // Immediate tactical bonuses/penalties
    if (pos.turn === SIDE_WHITE && openEscapeRays >= 1) {
      return MATE_SCORE - 1;
    }
    if (pos.turn === SIDE_BLACK && openEscapeRays >= 2) {
      // Unless Black can capture king RIGHT NOW
      if (findKingCaptureInOne(board, k) !== null) return MATE_SCORE - 1;
      score += 18000;
    } else if (pos.turn === SIDE_BLACK && openEscapeRays === 1) {
      if (findKingCaptureInOne(board, k) !== null) return MATE_SCORE - 1;
      score += 1400; // Forces Black to spend a tempo blocking!
    } else if (pos.turn === SIDE_WHITE && openEscapeRays === 0) {
      // Check if King is under 1-move capture threat on Black's upcoming turn
      if (findKingCaptureInOne(board, k) !== null) {
        score -= 900; // Urgent threat!
      }
    }

    // King mobility & freedom
    score += kingSpace * 18;
    if (kingSpace === 0) score -= 500;
    else if (kingSpace === 1) score -= 180;

    // King surround / adjacent pressure (remember: empty throne is hostile!)
    const adjL = kx > 0 ? board[k - 1] : -1;
    const adjR = kx < 8 ? board[k + 1] : -1;
    const adjU = ky > 0 ? board[k - SIZE] : -1;
    const adjD = ky < 8 ? board[k + SIZE] : -1;
    const hostileL = adjL === BLACK || (adjL === EMPTY && k - 1 === THRONE);
    const hostileR = adjR === BLACK || (adjR === EMPTY && k + 1 === THRONE);
    const hostileU = adjU === BLACK || (adjU === EMPTY && k - SIZE === THRONE);
    const hostileD = adjD === BLACK || (adjD === EMPTY && k + SIZE === THRONE);
    const hostileAdj = (hostileL ? 1 : 0) + (hostileR ? 1 : 0) + (hostileU ? 1 : 0) + (hostileD ? 1 : 0);

    // Remember Bannerlord 2-side sandwich rule!
    if (k !== THRONE) {
      if (hostileL && adjR === EMPTY && rNotThrone(k + 1) && kx < 8) score -= 210;
      if (hostileR && adjL === EMPTY && rNotThrone(k - 1) && kx > 0) score -= 210;
      if (hostileU && adjD === EMPTY && rNotThrone(k + SIZE) && ky < 8) score -= 210;
      if (hostileD && adjU === EMPTY && rNotThrone(k - SIZE) && ky > 0) score -= 210;
    }
    score -= hostileAdj * 65;

    // Reward king reaching files/ranks with few attackers blocking the way to an edge
    let minBlockers = 99;
    // Left
    if (kx > 0) {
      let bl = 0;
      for (let x = kx - 1; x >= 0; x--) {
        const idx = ky * SIZE + x;
        if (idx === THRONE) { bl += 3; break; }
        if (board[idx] === BLACK) bl++;
        else if (board[idx] === WHITE) bl += 0.4;
      }
      if (bl < minBlockers) minBlockers = bl;
      if (bl === 1 && !hostileL) score += 90;
    }
    // Right
    if (kx < 8) {
      let bl = 0;
      for (let x = kx + 1; x < SIZE; x++) {
        const idx = ky * SIZE + x;
        if (idx === THRONE) { bl += 3; break; }
        if (board[idx] === BLACK) bl++;
        else if (board[idx] === WHITE) bl += 0.4;
      }
      if (bl < minBlockers) minBlockers = bl;
      if (bl === 1 && !hostileR) score += 90;
    }
    // Up
    if (ky > 0) {
      let bl = 0;
      for (let y = ky - 1; y >= 0; y--) {
        const idx = y * SIZE + kx;
        if (idx === THRONE) { bl += 3; break; }
        if (board[idx] === BLACK) bl++;
        else if (board[idx] === WHITE) bl += 0.4;
      }
      if (bl < minBlockers) minBlockers = bl;
      if (bl === 1 && !hostileU) score += 90;
    }
    // Down
    if (ky < 8) {
      let bl = 0;
      for (let y = ky + 1; y < SIZE; y++) {
        const idx = y * SIZE + kx;
        if (idx === THRONE) { bl += 3; break; }
        if (board[idx] === BLACK) bl++;
        else if (board[idx] === WHITE) bl += 0.4;
      }
      if (bl < minBlockers) minBlockers = bl;
      if (bl === 1 && !hostileD) score += 90;
    }
    score -= minBlockers * 45;

    // 3. Piece-level activity, PST, proximity to king, and outer-ring blockade coverage
    let topEdgeGuard = 0, botEdgeGuard = 0, leftEdgeGuard = 0, rightEdgeGuard = 0;
    for (let i = 0; i < CELLS; i++) {
      const p = board[i];
      if (p === EMPTY) continue;
      const x = i % SIZE;
      const y = (i / SIZE) | 0;
      const dk = Math.abs(x - kx) + Math.abs(y - ky);

      if (p === BLACK) {
        score -= BLACK_PST[i];
        if (dk <= 3) blackNearKing++;
        // Count local 1-step mobility (fast!)
        if (x > 0 && board[i - 1] === EMPTY && i - 1 !== THRONE) blackMobility++;
        if (x < 8 && board[i + 1] === EMPTY && i + 1 !== THRONE) blackMobility++;
        if (y > 0 && board[i - SIZE] === EMPTY && i - SIZE !== THRONE) blackMobility++;
        if (y < 8 && board[i + SIZE] === EMPTY && i + SIZE !== THRONE) blackMobility++;
        // Track Black's perimeter blockade coverage on ranks/files 0-2 and 6-8
        if (y <= 1) topEdgeGuard++;
        if (y >= 7) botEdgeGuard++;
        if (x <= 1) leftEdgeGuard++;
        if (x >= 7) rightEdgeGuard++;
      } else if (p === WHITE) {
        score += WHITE_PST[i];
        if (dk <= 3) whiteNearKing++;
        if (x > 0 && board[i - 1] === EMPTY && i - 1 !== THRONE) whiteMobility++;
        if (x < 8 && board[i + 1] === EMPTY && i + 1 !== THRONE) whiteMobility++;
        if (y > 0 && board[i - SIZE] === EMPTY && i - SIZE !== THRONE) whiteMobility++;
        if (y < 8 && board[i + SIZE] === EMPTY && i + SIZE !== THRONE) whiteMobility++;
      }
    }

    score += (whiteMobility - blackMobility) * 4;
    score += (whiteNearKing - blackNearKing) * 14;

    // Reward Black for maintaining a balanced perimeter seal on all 4 sides
    const minSide = Math.min(topEdgeGuard, botEdgeGuard, leftEdgeGuard, rightEdgeGuard);
    score -= minSide * 22;

    // Slight tempo bonus for side to move
    if (pos.turn === SIDE_WHITE) {
      return score + 12;
    } else {
      return -score + 12;
    }
  }

  function rNotThrone(idx) {
    return idx !== THRONE;
  }

  // =========================================================
  // Transposition Table (fixed size power-of-2 typed arrays)
  // =========================================================
  const TT_BITS = 20; // 1,048,576 entries (~20 MB total)
  const TT_SIZE = 1 << TT_BITS;
  const TT_MASK = TT_SIZE - 1;
  const TT_FLAG_NONE = 0;
  const TT_FLAG_EXACT = 1;
  const TT_FLAG_LOWER = 2; // alpha/fail-high
  const TT_FLAG_UPPER = 3; // beta/fail-low

  class TablutAI {
    constructor() {
      this.ttKeyHi = new Int32Array(TT_SIZE);
      this.ttKeyLo = new Int32Array(TT_SIZE);
      this.ttScore = new Int32Array(TT_SIZE);
      this.ttMove = new Int32Array(TT_SIZE);
      this.ttDepth = new Int8Array(TT_SIZE);
      this.ttFlag = new Uint8Array(TT_SIZE);
      this.ttGen = new Uint8Array(TT_SIZE);
      this.gen = 1;

      this.killers1 = new Int32Array(64);
      this.killers2 = new Int32Array(64);
      this.history = new Int32Array(CELLS * CELLS);

      // Per-ply preallocated move buffers to avoid GC pressure during search
      this.moveBufs = [];
      this.scoreBufs = [];
      for (let i = 0; i < 64; i++) {
        this.moveBufs.push(new Int32Array(256));
        this.scoreBufs.push(new Int32Array(256));
      }

      // Per-ply undo buffers (up to 4 captured pieces per move)
      this.capIdx = new Int8Array(64 * 4);
      this.capPiece = new Uint8Array(64 * 4);

      this.nodes = 0;
      this.ttHits = 0;
      this.deadline = 0;
      this.aborted = false;
      this.repMap = new Map();
    }

    clearTT() {
      this.ttGen.fill(0);
      this.gen = 1;
    }

    newSearch(timeLimitMs, historyHashes) {
      this.gen = (this.gen + 1) & 0xff;
      if (this.gen === 0) {
        this.ttGen.fill(0);
        this.gen = 1;
      }
      this.killers1.fill(-1);
      this.killers2.fill(-1);
      // Gently decay history heuristic
      for (let i = 0; i < this.history.length; i++) {
        this.history[i] >>= 1;
      }
      this.nodes = 0;
      this.ttHits = 0;
      this.aborted = false;
      this.deadline = timeLimitMs > 0 ? Date.now() + timeLimitMs : 0;

      this.repMap.clear();
      if (historyHashes) {
        for (let i = 0; i < historyHashes.length; i++) {
          const k = historyHashes[i];
          this.repMap.set(k, (this.repMap.get(k) || 0) + 1);
        }
      }
    }

    hashKey(pos) {
      // Combine two 32-bit halves into a safe JS string key only for root repetition tracking
      return pos.hashHi + ',' + pos.hashLo;
    }

    probeTT(hi, lo, depth, alpha, beta, ply) {
      const idx = (hi ^ (lo * 31)) & TT_MASK;
      if (this.ttKeyHi[idx] === hi && this.ttKeyLo[idx] === lo && this.ttFlag[idx] !== TT_FLAG_NONE) {
        const ttMove = this.ttMove[idx];
        if (this.ttDepth[idx] >= depth) {
          let score = this.ttScore[idx];
          if (score > MATE_SCORE - 100) score -= ply;
          else if (score < -MATE_SCORE + 100) score += ply;
          const flag = this.ttFlag[idx];
          if (flag === TT_FLAG_EXACT) {
            this.ttHits++;
            return { hit: true, score, move: ttMove };
          }
          if (flag === TT_FLAG_LOWER && score >= beta) {
            this.ttHits++;
            return { hit: true, score, move: ttMove };
          }
          if (flag === TT_FLAG_UPPER && score <= alpha) {
            this.ttHits++;
            return { hit: true, score, move: ttMove };
          }
        }
        return { hit: false, score: 0, move: ttMove };
      }
      return { hit: false, score: 0, move: -1 };
    }

    storeTT(hi, lo, depth, score, flag, bestMove, ply) {
      const idx = (hi ^ (lo * 31)) & TT_MASK;
      let s = score;
      if (s > MATE_SCORE - 100) s += ply;
      else if (s < -MATE_SCORE + 100) s -= ply;

      const sameKey = this.ttKeyHi[idx] === hi && this.ttKeyLo[idx] === lo;
      if (!sameKey || this.ttGen[idx] !== this.gen || depth >= this.ttDepth[idx] || flag === TT_FLAG_EXACT) {
        this.ttKeyHi[idx] = hi;
        this.ttKeyLo[idx] = lo;
        this.ttScore[idx] = s;
        this.ttDepth[idx] = depth;
        this.ttFlag[idx] = flag;
        this.ttGen[idx] = this.gen;
        if (bestMove >= 0) this.ttMove[idx] = bestMove;
      }
    }

    // Check if moving `mover` to `to` captures anything (fast scoring heuristic, no board mutation)
    countCapturePotential(board, to, mover) {
      const x = to % SIZE;
      const y = (to / SIZE) | 0;
      let cap = 0;
      if (x > 1) {
        const vp = board[to - 1];
        if (isEnemySide(mover, vp)) {
          const hp = board[to - 2];
          if (isSameSide(mover, hp) || (hp === EMPTY && to - 2 === THRONE)) {
            cap += vp === KING ? 100000 : 1200;
          }
        }
      }
      if (x < 7) {
        const vp = board[to + 1];
        if (isEnemySide(mover, vp)) {
          const hp = board[to + 2];
          if (isSameSide(mover, hp) || (hp === EMPTY && to + 2 === THRONE)) {
            cap += vp === KING ? 100000 : 1200;
          }
        }
      }
      if (y > 1) {
        const vp = board[to - SIZE];
        if (isEnemySide(mover, vp)) {
          const hp = board[to - SIZE * 2];
          if (isSameSide(mover, hp) || (hp === EMPTY && to - SIZE * 2 === THRONE)) {
            cap += vp === KING ? 100000 : 1200;
          }
        }
      }
      if (y < 7) {
        const vp = board[to + SIZE];
        if (isEnemySide(mover, vp)) {
          const hp = board[to + SIZE * 2];
          if (isSameSide(mover, hp) || (hp === EMPTY && to + SIZE * 2 === THRONE)) {
            cap += vp === KING ? 100000 : 1200;
          }
        }
      }
      return cap;
    }

    generateOrderedMoves(pos, ply, ttMove) {
      const board = pos.board;
      const turn = pos.turn;
      const mBuf = this.moveBufs[ply];
      const sBuf = this.scoreBufs[ply];
      const k1 = this.killers1[ply];
      const k2 = this.killers2[ply];
      const kx = pos.kingIdx >= 0 ? pos.kingIdx % SIZE : -99;
      const ky = pos.kingIdx >= 0 ? (pos.kingIdx / SIZE) | 0 : -99;
      let count = 0;

      const pushMove = (from, to, mover) => {
        const mv = from | (to << 7);
        let sc = 0;
        if (mv === ttMove) {
          sc = 10000000;
        } else if (mover === KING && IS_EDGE[to]) {
          sc = 9000000;
        } else {
          const cap = this.countCapturePotential(board, to, mover);
          if (cap > 0) {
            sc = 5000000 + cap;
          } else if (mv === k1) {
            sc = 2000000;
          } else if (mv === k2) {
            sc = 1900000;
          } else {
            sc = this.history[from * CELLS + to];
            if (mover === KING) {
              sc += (4 - DIST_TO_EDGE[to]) * 60 + 250;
            } else if (turn === SIDE_BLACK) {
              const tx = to % SIZE, ty = (to / SIZE) | 0;
              // Prefer moves that block king's row/col or close in on king
              if (tx === kx || ty === ky) sc += 180;
              const d = Math.abs(tx - kx) + Math.abs(ty - ky);
              if (d === 1) sc += 260;
              else if (d <= 3) sc += 60;
            }
          }
        }
        mBuf[count] = mv;
        sBuf[count] = sc;
        count++;
      };

      for (let i = 0; i < CELLS; i++) {
        const p = board[i];
        if (sideOfPiece(p) !== turn) continue;
        const fx = i % SIZE;
        const fy = (i / SIZE) | 0;
        for (let x = fx - 1; x >= 0; x--) {
          const idx = fy * SIZE + x;
          if (board[idx] !== EMPTY || idx === THRONE) break;
          pushMove(i, idx, p);
        }
        for (let x = fx + 1; x < SIZE; x++) {
          const idx = fy * SIZE + x;
          if (board[idx] !== EMPTY || idx === THRONE) break;
          pushMove(i, idx, p);
        }
        for (let y = fy - 1; y >= 0; y--) {
          const idx = y * SIZE + fx;
          if (board[idx] !== EMPTY || idx === THRONE) break;
          pushMove(i, idx, p);
        }
        for (let y = fy + 1; y < SIZE; y++) {
          const idx = y * SIZE + fx;
          if (board[idx] !== EMPTY || idx === THRONE) break;
          pushMove(i, idx, p);
        }
      }
      return count;
    }

    // Selection sort next best move lazily (fast because alpha-beta cuts early!)
    pickNextMove(mBuf, sBuf, start, count) {
      let bestIdx = start;
      let bestScore = sBuf[start];
      for (let i = start + 1; i < count; i++) {
        if (sBuf[i] > bestScore) {
          bestScore = sBuf[i];
          bestIdx = i;
        }
      }
      if (bestIdx !== start) {
        const tm = mBuf[start]; mBuf[start] = mBuf[bestIdx]; mBuf[bestIdx] = tm;
        const ts = sBuf[start]; sBuf[start] = sBuf[bestIdx]; sBuf[bestIdx] = ts;
      }
      return mBuf[start];
    }

    // In-place fast makeMove with exact undo info stored at `ply`
    doMove(pos, mv, ply) {
      const from = mv & 127;
      const to = (mv >> 7) & 127;
      const board = pos.board;
      const mover = board[from];
      const oldKingIdx = pos.kingIdx;

      board[from] = EMPTY;
      board[to] = mover;
      pos.hashHi ^= Z_PIECE_HI[mover * CELLS + from] ^ Z_PIECE_HI[mover * CELLS + to];
      pos.hashLo ^= Z_PIECE_LO[mover * CELLS + from] ^ Z_PIECE_LO[mover * CELLS + to];
      if (mover === KING) pos.kingIdx = to;

      // Check captures in 4 directions
      const x = to % SIZE;
      const y = (to / SIZE) | 0;
      const base = ply * 4;
      let capCount = 0;

      if (x > 1) {
        const vIdx = to - 1, vp = board[vIdx];
        if (isEnemySide(mover, vp)) {
          const hIdx = to - 2, hp = board[hIdx];
          if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
            this.capIdx[base + capCount] = vIdx;
            this.capPiece[base + capCount] = vp;
            capCount++;
            board[vIdx] = EMPTY;
            pos.hashHi ^= Z_PIECE_HI[vp * CELLS + vIdx];
            pos.hashLo ^= Z_PIECE_LO[vp * CELLS + vIdx];
            if (vp === BLACK) pos.blackCount--;
            else if (vp === WHITE) pos.whiteCount--;
            else pos.kingIdx = -1;
          }
        }
      }
      if (x < 7) {
        const vIdx = to + 1, vp = board[vIdx];
        if (isEnemySide(mover, vp)) {
          const hIdx = to + 2, hp = board[hIdx];
          if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
            this.capIdx[base + capCount] = vIdx;
            this.capPiece[base + capCount] = vp;
            capCount++;
            board[vIdx] = EMPTY;
            pos.hashHi ^= Z_PIECE_HI[vp * CELLS + vIdx];
            pos.hashLo ^= Z_PIECE_LO[vp * CELLS + vIdx];
            if (vp === BLACK) pos.blackCount--;
            else if (vp === WHITE) pos.whiteCount--;
            else pos.kingIdx = -1;
          }
        }
      }
      if (y > 1) {
        const vIdx = to - SIZE, vp = board[vIdx];
        if (isEnemySide(mover, vp)) {
          const hIdx = to - SIZE * 2, hp = board[hIdx];
          if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
            this.capIdx[base + capCount] = vIdx;
            this.capPiece[base + capCount] = vp;
            capCount++;
            board[vIdx] = EMPTY;
            pos.hashHi ^= Z_PIECE_HI[vp * CELLS + vIdx];
            pos.hashLo ^= Z_PIECE_LO[vp * CELLS + vIdx];
            if (vp === BLACK) pos.blackCount--;
            else if (vp === WHITE) pos.whiteCount--;
            else pos.kingIdx = -1;
          }
        }
      }
      if (y < 7) {
        const vIdx = to + SIZE, vp = board[vIdx];
        if (isEnemySide(mover, vp)) {
          const hIdx = to + SIZE * 2, hp = board[hIdx];
          if (isSameSide(mover, hp) || (hp === EMPTY && hIdx === THRONE)) {
            this.capIdx[base + capCount] = vIdx;
            this.capPiece[base + capCount] = vp;
            capCount++;
            board[vIdx] = EMPTY;
            pos.hashHi ^= Z_PIECE_HI[vp * CELLS + vIdx];
            pos.hashLo ^= Z_PIECE_LO[vp * CELLS + vIdx];
            if (vp === BLACK) pos.blackCount--;
            else if (vp === WHITE) pos.whiteCount--;
            else pos.kingIdx = -1;
          }
        }
      }

      pos.turn = opponentOf(pos.turn);
      pos.hashHi ^= Z_TURN_HI;
      pos.hashLo ^= Z_TURN_LO;

      return (capCount << 8) | (oldKingIdx + 1);
    }

    undoMove(pos, mv, ply, undoToken) {
      const from = mv & 127;
      const to = (mv >> 7) & 127;
      const capCount = undoToken >> 8;
      const oldKingIdx = (undoToken & 255) - 1;
      const board = pos.board;

      pos.turn = opponentOf(pos.turn);
      pos.hashHi ^= Z_TURN_HI;
      pos.hashLo ^= Z_TURN_LO;

      const base = ply * 4;
      for (let i = capCount - 1; i >= 0; i--) {
        const vIdx = this.capIdx[base + i];
        const vp = this.capPiece[base + i];
        board[vIdx] = vp;
        pos.hashHi ^= Z_PIECE_HI[vp * CELLS + vIdx];
        pos.hashLo ^= Z_PIECE_LO[vp * CELLS + vIdx];
        if (vp === BLACK) pos.blackCount++;
        else if (vp === WHITE) pos.whiteCount++;
      }

      const mover = board[to];
      board[from] = mover;
      board[to] = EMPTY;
      pos.hashHi ^= Z_PIECE_HI[mover * CELLS + from] ^ Z_PIECE_HI[mover * CELLS + to];
      pos.hashLo ^= Z_PIECE_LO[mover * CELLS + from] ^ Z_PIECE_LO[mover * CELLS + to];
      pos.kingIdx = oldKingIdx;
    }

    negamax(pos, depth, alpha, beta, ply, allowNull) {
      this.nodes++;
      if ((this.nodes & 2047) === 0 && this.deadline > 0 && Date.now() >= this.deadline) {
        this.aborted = true;
        return 0;
      }

      // Immediate terminal check
      if (pos.kingIdx === -1) return pos.turn === SIDE_BLACK ? MATE_SCORE - ply : -(MATE_SCORE - ply);
      if (IS_EDGE[pos.kingIdx]) return pos.turn === SIDE_WHITE ? MATE_SCORE - ply : -(MATE_SCORE - ply);

      // Avoid looping into already-seen positions in the real game history
      if (ply > 0 && this.repMap.size > 0) {
        const rk = this.hashKey(pos);
        if ((this.repMap.get(rk) || 0) >= 2) {
          return -50; // Discourage pointless threefold oscillation
        }
      }

      // Fast 1-ply mate check (exact!)
      if (pos.turn === SIDE_WHITE) {
        if (countKingEscapeRays(pos.board, pos.kingIdx) > 0) {
          return MATE_SCORE - (ply + 1);
        }
      } else {
        if (findKingCaptureInOne(pos.board, pos.kingIdx) !== null) {
          return MATE_SCORE - (ply + 1);
        }
      }

      if (depth <= 0 || ply >= 60) {
        return evaluate(pos);
      }

      const origAlpha = alpha;
      const hi = pos.hashHi;
      const lo = pos.hashLo;
      const tt = this.probeTT(hi, lo, depth, alpha, beta, ply);
      if (tt.hit && ply > 0) {
        return tt.score;
      }

      const count = this.generateOrderedMoves(pos, ply, tt.move);
      if (count === 0) {
        return -(MATE_SCORE - ply); // No legal moves => current side loses!
      }

      const mBuf = this.moveBufs[ply];
      const sBuf = this.scoreBufs[ply];
      let bestMove = mBuf[0];
      let bestScore = -INF;

      for (let i = 0; i < count; i++) {
        const mv = this.pickNextMove(mBuf, sBuf, i, count);
        const undoToken = this.doMove(pos, mv, ply);
        const isCapture = (undoToken >> 8) > 0;

        // Check if mover was the King (note: kingIdx is already updated to `to` after doMove)
        const movedKing = ((mv >> 7) & 127) === pos.kingIdx;
        let score;
        if (i === 0) {
          score = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1, true);
        } else {
          // Mild LMR for late quiet moves at deeper plies
          let reduction = 0;
          if (depth >= 3 && i >= 12 && !isCapture && !movedKing) {
            reduction = i >= 28 ? 2 : 1;
          }
          // Principal Variation Search (zero-window probe)
          score = -this.negamax(pos, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true);
          if (score > alpha && (reduction > 0 || score < beta)) {
            score = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1, true);
          }
        }

        this.undoMove(pos, mv, ply, undoToken);

        if (this.aborted) return 0;

        if (score > bestScore) {
          bestScore = score;
          bestMove = mv;
        }
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) {
            // Update killer & history heuristics on quiet cutoffs
            if (!isCapture) {
              if (this.killers1[ply] !== mv) {
                this.killers2[ply] = this.killers1[ply];
                this.killers1[ply] = mv;
              }
              const from = mv & 127;
              const to = (mv >> 7) & 127;
              this.history[from * CELLS + to] += depth * depth;
            }
            break;
          }
        }
      }

      let flag = TT_FLAG_EXACT;
      if (bestScore <= origAlpha) flag = TT_FLAG_UPPER;
      else if (bestScore >= beta) flag = TT_FLAG_LOWER;
      this.storeTT(hi, lo, depth, bestScore, flag, bestMove, ply);

      return bestScore;
    }

    extractPV(pos, maxLen) {
      const pv = [];
      const cur = clonePosition(pos);
      const seen = new Set();
      for (let i = 0; i < maxLen; i++) {
        const key = this.hashKey(cur);
        if (seen.has(key)) break;
        seen.add(key);
        const idx = (cur.hashHi ^ (cur.hashLo * 31)) & TT_MASK;
        if (this.ttKeyHi[idx] !== cur.hashHi || this.ttKeyLo[idx] !== cur.hashLo || this.ttMove[idx] < 0) {
          break;
        }
        const mv = this.ttMove[idx];
        const from = mv & 127;
        const to = (mv >> 7) & 127;
        if (!isLegalMove(cur, from, to)) break;
        pv.push({ from, to, alg: moveToAlg(from, to) });
        const next = makeMoveCopy(cur, from, to);
        cur.board = next.position.board;
        cur.turn = next.position.turn;
        cur.kingIdx = next.position.kingIdx;
        cur.blackCount = next.position.blackCount;
        cur.whiteCount = next.position.whiteCount;
        cur.hashHi = next.position.hashHi;
        cur.hashLo = next.position.hashLo;
        if (next.winner !== 0) break;
      }
      return pv;
    }

    // Main entry point: iterative deepening Alpha-Beta with optional maxDepth & timeLimitMs
    search(inputPos, options) {
      const opts = options || {};
      const timeLimitMs = opts.timeLimitMs !== undefined ? opts.timeLimitMs : 2000;
      const maxDepth = opts.maxDepth !== undefined ? opts.maxDepth : 12;
      const historyHashes = opts.historyHashes || null;
      const onProgress = opts.onProgress || null;

      const startTime = Date.now();
      const pos = clonePosition(inputPos);
      this.newSearch(timeLimitMs, historyHashes);

      const winner = getWinner(pos);
      if (winner !== 0) {
        return { bestMove: null, score: winner === pos.turn ? MATE_SCORE : -MATE_SCORE, depth: 0, nodes: 0, elapsedMs: 0, pv: [], gameOver: winner };
      }

      // Check exact immediate winning move first
      const immWin = findImmediateWin(pos);
      if (immWin) {
        const mv = immWin.from | (immWin.to << 7);
        this.storeTT(pos.hashHi, pos.hashLo, 60, MATE_SCORE - 1, TT_FLAG_EXACT, mv, 0);
        return {
          bestMove: immWin,
          score: MATE_SCORE - 1,
          depth: 1,
          nodes: 1,
          ttHits: 0,
          elapsedMs: Date.now() - startTime,
          nps: 0,
          pv: [{ from: immWin.from, to: immWin.to, alg: moveToAlg(immWin.from, immWin.to) }],
          mateIn: 1
        };
      }

      const rootCount = this.generateOrderedMoves(pos, 0, -1);
      if (rootCount === 0) {
        return { bestMove: null, score: -MATE_SCORE, depth: 0, nodes: 0, elapsedMs: 0, pv: [], gameOver: opponentOf(pos.turn) };
      }

      // Copy root moves into a dedicated array so ply-0 move ordering improves every iteration
      const rootMoves = [];
      for (let i = 0; i < rootCount; i++) {
        rootMoves.push({ mv: this.moveBufs[0][i], score: this.scoreBufs[0][i] });
      }
      rootMoves.sort((a, b) => b.score - a.score);

      let bestMove = rootMoves[0].mv;
      let bestScore = 0;
      let completedDepth = 0;
      let bestPV = [];

      for (let depth = 1; depth <= maxDepth; depth++) {
        let iterBestMove = rootMoves[0].mv;
        let iterBestScore = -INF;
        let alpha = -INF;
        const beta = INF;
        const scores = new Array(rootMoves.length);

        for (let i = 0; i < rootMoves.length; i++) {
          const mv = rootMoves[i].mv;
          const undoToken = this.doMove(pos, mv, 0);
          let sc;
          if (i === 0) {
            sc = -this.negamax(pos, depth - 1, -beta, -alpha, 1, true);
          } else {
            sc = -this.negamax(pos, depth - 1, -alpha - 1, -alpha, 1, true);
            if (sc > alpha && sc < beta && !this.aborted) {
              sc = -this.negamax(pos, depth - 1, -beta, -alpha, 1, true);
            }
          }
          this.undoMove(pos, mv, 0, undoToken);

          if (this.aborted) break;

          // Slightly penalize moves that repeat an already-played board position at root
          if (this.repMap.size > 0) {
            const tmp = makeMoveCopy(pos, mv & 127, (mv >> 7) & 127);
            const cnt = this.repMap.get(this.hashKey(tmp.position)) || 0;
            if (cnt >= 1 && Math.abs(sc) < MATE_SCORE - 100) {
              sc -= cnt * 40;
            }
          }

          scores[i] = sc;
          if (sc > iterBestScore) {
            iterBestScore = sc;
            iterBestMove = mv;
          }
          if (sc > alpha) {
            alpha = sc;
          }
        }

        if (this.aborted) break;

        bestMove = iterBestMove;
        bestScore = iterBestScore;
        completedDepth = depth;
        this.storeTT(pos.hashHi, pos.hashLo, depth, bestScore, TT_FLAG_EXACT, bestMove, 0);

        // Reorder root moves for next iteration
        for (let i = 0; i < rootMoves.length; i++) {
          rootMoves[i].score = scores[i];
        }
        rootMoves.sort((a, b) => b.score - a.score);

        bestPV = this.extractPV(pos, Math.min(8, depth + 2));
        if (bestPV.length === 0) {
          bestPV = [{ from: bestMove & 127, to: (bestMove >> 7) & 127, alg: moveToAlg(bestMove & 127, (bestMove >> 7) & 127) }];
        }

        const elapsedMs = Date.now() - startTime;
        if (onProgress) {
          onProgress({
            bestMove: { from: bestMove & 127, to: (bestMove >> 7) & 127 },
            score: bestScore,
            depth: completedDepth,
            nodes: this.nodes,
            ttHits: this.ttHits,
            elapsedMs,
            nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
            pv: bestPV,
            mateIn: Math.abs(bestScore) > MATE_SCORE - 100 ? Math.ceil((MATE_SCORE - Math.abs(bestScore) + 1) / 2) : 0,
            topMoves: rootMoves.slice(0, 3).map(r => ({
              from: r.mv & 127,
              to: (r.mv >> 7) & 127,
              alg: moveToAlg(r.mv & 127, (r.mv >> 7) & 127),
              score: r.score
            }))
          });
        }

        // Forced win found -> no need to search deeper
        if (bestScore >= MATE_SCORE - 100) break;
        // Stop early if over 65% of time budget already used
        if (timeLimitMs > 0 && elapsedMs > timeLimitMs * 0.65 && depth >= 3) break;
      }

      const elapsedMs = Date.now() - startTime;
      const from = bestMove & 127;
      const to = (bestMove >> 7) & 127;
      return {
        bestMove: { from, to },
        score: bestScore,
        depth: completedDepth,
        nodes: this.nodes,
        ttHits: this.ttHits,
        elapsedMs,
        nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
        pv: bestPV,
        mateIn: Math.abs(bestScore) > MATE_SCORE - 100 ? Math.ceil((MATE_SCORE - Math.abs(bestScore) + 1) / 2) : 0,
        topMoves: rootMoves.slice(0, 3).map(r => ({
          from: r.mv & 127,
          to: (r.mv >> 7) & 127,
          alg: moveToAlg(r.mv & 127, (r.mv >> 7) & 127),
          score: r.score
        }))
      };
    }
  }

  return {
    SIZE,
    CELLS,
    THRONE,
    THRONE_X,
    THRONE_Y,
    EMPTY,
    BLACK,
    WHITE,
    KING,
    SIDE_BLACK,
    SIDE_WHITE,
    IS_EDGE,
    MATE_SCORE,
    createInitialBoard,
    createPosition,
    clonePosition,
    positionToString,
    parsePositionString,
    isLegalMove,
    getLegalDestinations,
    getAllLegalMoves,
    makeMoveCopy,
    getWinner,
    evaluate,
    countKingEscapeRays,
    findKingCaptureInOne,
    findImmediateWin,
    sideOfPiece,
    opponentOf,
    coordToIndex,
    indexToXY,
    indexToAlg,
    moveToAlg,
    TablutAI
  };
});
