(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.KonaneEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Exact rules from Bannerlord SandBox.BoardGames.BoardGameKonane
  // 6x6 board, alternating checkerboard, 18 Black (first) vs 18 White
  const SIZE = 6;
  const CELLS = 36;
  const EMPTY = 0;
  const BLACK = 1; // Player 1 (starts first)
  const WHITE = 2; // Player 2

  const PHASE_REMOVE_1 = 0;
  const PHASE_REMOVE_2 = 1;
  const PHASE_PLAY = 2;

  const INF = 1000000;
  const MATE = 900000;

  // Opening removal candidates per BoardGameKonane.CheckForRemovablePawns
  const FIRST_REMOVALS = [
    [0, 0], [5, 0], [0, 5], [5, 5],
    [2, 2], [3, 2], [2, 3], [3, 3]
  ];
  const SECOND_REMOVAL_MAP = {
    '0,0': [[1, 0], [0, 1]],
    '5,0': [[4, 0], [5, 1]],
    '0,5': [[0, 4], [1, 5]],
    '5,5': [[5, 4], [4, 5]],
    '2,2': [[2, 3], [3, 2]],
    '3,2': [[2, 2], [3, 3]],
    '2,3': [[3, 3], [2, 2]],
    '3,3': [[2, 3], [3, 2]]
  };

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

  const rng = mulberry32(0x1337c0de);
  const Z_HI = new Int32Array(3 * CELLS);
  const Z_LO = new Int32Array(3 * CELLS);
  for (let p = 1; p <= 2; p++) {
    for (let i = 0; i < CELLS; i++) {
      Z_HI[p * CELLS + i] = rng() | 0;
      Z_LO[p * CELLS + i] = rng() | 0;
    }
  }
  const Z_TURN_HI = rng() | 0;
  const Z_TURN_LO = rng() | 0;

  function opponentOf(side) {
    return side === BLACK ? WHITE : BLACK;
  }

  function idxToAlg(idx) {
    return String.fromCharCode(65 + (idx % SIZE)) + (((idx / SIZE) | 0) + 1);
  }

  function moveToAlg(m) {
    if (m.remove !== undefined) return `移除 ${idxToAlg(m.remove)}`;
    return `${idxToAlg(m.from)} → ${idxToAlg(m.to)}`;
  }

  function createInitialBoard() {
    const b = new Uint8Array(CELLS);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        // Row even: x even = BLACK, x odd = WHITE
        // Row odd:  x even = WHITE, x odd = BLACK
        b[y * SIZE + x] = ((x + y) & 1) === 0 ? BLACK : WHITE;
      }
    }
    return b;
  }

  function computeHash(board, turn) {
    let hi = 0, lo = 0;
    for (let i = 0; i < CELLS; i++) {
      const p = board[i];
      if (p) { hi ^= Z_HI[p * CELLS + i]; lo ^= Z_LO[p * CELLS + i]; }
    }
    if (turn === WHITE) { hi ^= Z_TURN_HI; lo ^= Z_TURN_LO; }
    return { hi, lo };
  }

  function createPosition(board, turn, phase, firstRemovedIdx) {
    const b = board ? new Uint8Array(board) : createInitialBoard();
    const t = turn || BLACK;
    let bc = 0, wc = 0;
    for (let i = 0; i < CELLS; i++) {
      if (b[i] === BLACK) bc++;
      else if (b[i] === WHITE) wc++;
    }
    let ph = phase;
    if (ph === undefined) {
      const removed = CELLS - bc - wc;
      ph = removed === 0 ? PHASE_REMOVE_1 : removed === 1 ? PHASE_REMOVE_2 : PHASE_PLAY;
    }
    let fr = firstRemovedIdx !== undefined ? firstRemovedIdx : -1;
    if (ph === PHASE_REMOVE_2 && fr === -1) {
      for (let i = 0; i < CELLS; i++) if (b[i] === EMPTY) { fr = i; break; }
    }
    const h = computeHash(b, t);
    return { board: b, turn: t, phase: ph, firstRemoved: fr, blackCount: bc, whiteCount: wc, hashHi: h.hi, hashLo: h.lo };
  }

  function clonePosition(pos) {
    return {
      board: new Uint8Array(pos.board),
      turn: pos.turn,
      phase: pos.phase,
      firstRemoved: pos.firstRemoved,
      blackCount: pos.blackCount,
      whiteCount: pos.whiteCount,
      hashHi: pos.hashHi,
      hashLo: pos.hashLo
    };
  }

  function positionToString(pos) {
    let s = (pos.turn === BLACK ? 'B' : 'W') + ':' + pos.phase + ':' + pos.firstRemoved + ':';
    for (let i = 0; i < CELLS; i++) s += pos.board[i];
    return s;
  }

  function parsePositionString(str) {
    const parts = str.trim().split(':');
    if (parts.length !== 4 || parts[3].length !== CELLS) return null;
    const turn = parts[0] === 'W' ? WHITE : BLACK;
    const phase = parseInt(parts[1], 10);
    const fr = parseInt(parts[2], 10);
    const b = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      const v = parts[3].charCodeAt(i) - 48;
      if (v < 0 || v > 2) return null;
      b[i] = v;
    }
    return createPosition(b, turn, phase, fr);
  }

  // Exact Bannerlord jump moves: straight-line 1-hop (dist 2) or 2-hop (dist 4)
  function getLegalMoves(pos, side) {
    const s = side || pos.turn;
    const b = pos.board;
    const moves = [];

    if (pos.phase === PHASE_REMOVE_1) {
      for (const [x, y] of FIRST_REMOVALS) {
        const idx = y * SIZE + x;
        if (b[idx] === s) moves.push({ remove: idx, from: idx, to: idx });
      }
      return moves;
    }
    if (pos.phase === PHASE_REMOVE_2) {
      const fx = pos.firstRemoved % SIZE;
      const fy = (pos.firstRemoved / SIZE) | 0;
      const cands = SECOND_REMOVAL_MAP[`${fx},${fy}`] || [];
      for (const [x, y] of cands) {
        const idx = y * SIZE + x;
        if (b[idx] === s) moves.push({ remove: idx, from: idx, to: idx });
      }
      return moves;
    }

    const opp = opponentOf(s);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const i = y * SIZE + x;
        if (b[i] !== s) continue;
        // Left
        if (x > 1 && b[i - 1] === opp && b[i - 2] === EMPTY) {
          moves.push({ from: i, to: i - 2 });
          if (x > 3 && b[i - 3] === opp && b[i - 4] === EMPTY) {
            moves.push({ from: i, to: i - 4 });
          }
        }
        // Right
        if (x < SIZE - 2 && b[i + 1] === opp && b[i + 2] === EMPTY) {
          moves.push({ from: i, to: i + 2 });
          if (x < 2 && b[i + 3] === opp && b[i + 4] === EMPTY) {
            moves.push({ from: i, to: i + 4 });
          }
        }
        // Up
        if (y > 1 && b[i - SIZE] === opp && b[i - 2 * SIZE] === EMPTY) {
          moves.push({ from: i, to: i - 2 * SIZE });
          if (y > 3 && b[i - 3 * SIZE] === opp && b[i - 4 * SIZE] === EMPTY) {
            moves.push({ from: i, to: i - 4 * SIZE });
          }
        }
        // Down
        if (y < SIZE - 2 && b[i + SIZE] === opp && b[i + 2 * SIZE] === EMPTY) {
          moves.push({ from: i, to: i + 2 * SIZE });
          if (y < 2 && b[i + 3 * SIZE] === opp && b[i + 4 * SIZE] === EMPTY) {
            moves.push({ from: i, to: i + 4 * SIZE });
          }
        }
      }
    }
    return moves;
  }

  function countMovesForSide(board, s) {
    const opp = opponentOf(s);
    let cnt = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const i = y * SIZE + x;
        if (board[i] !== s) continue;
        if (x > 1 && board[i - 1] === opp && board[i - 2] === EMPTY) {
          cnt++;
          if (x > 3 && board[i - 3] === opp && board[i - 4] === EMPTY) cnt++;
        }
        if (x < 4 && board[i + 1] === opp && board[i + 2] === EMPTY) {
          cnt++;
          if (x < 2 && board[i + 3] === opp && board[i + 4] === EMPTY) cnt++;
        }
        if (y > 1 && board[i - 6] === opp && board[i - 12] === EMPTY) {
          cnt++;
          if (y > 3 && board[i - 18] === opp && board[i - 24] === EMPTY) cnt++;
        }
        if (y < 4 && board[i + 6] === opp && board[i + 12] === EMPTY) {
          cnt++;
          if (y < 2 && board[i + 18] === opp && board[i + 24] === EMPTY) cnt++;
        }
      }
    }
    return cnt;
  }

  function getWinner(pos) {
    if (pos.phase !== PHASE_PLAY) return 0;
    if (countMovesForSide(pos.board, pos.turn) === 0) return opponentOf(pos.turn);
    return 0;
  }

  function isLegalMove(pos, from, to) {
    return getLegalMoves(pos).some(m => m.from === from && m.to === to);
  }

  function makeMoveCopy(pos, from, to) {
    const next = clonePosition(pos);
    const b = next.board;
    const captured = [];

    if (next.phase === PHASE_REMOVE_1) {
      captured.push({ idx: from, piece: b[from] });
      if (b[from] === BLACK) next.blackCount--; else next.whiteCount--;
      b[from] = EMPTY;
      next.firstRemoved = from;
      next.phase = PHASE_REMOVE_2;
      next.turn = opponentOf(next.turn);
    } else if (next.phase === PHASE_REMOVE_2) {
      captured.push({ idx: from, piece: b[from] });
      if (b[from] === BLACK) next.blackCount--; else next.whiteCount--;
      b[from] = EMPTY;
      next.phase = PHASE_PLAY;
      next.turn = opponentOf(next.turn);
    } else {
      const mover = b[from];
      b[from] = EMPTY;
      b[to] = mover;
      const fx = from % SIZE, fy = (from / SIZE) | 0;
      const tx = to % SIZE, ty = (to / SIZE) | 0;
      const dx = tx - fx, dy = ty - fy;
      if (Math.abs(dx) === 4 || Math.abs(dy) === 4) {
        const sx = dx / 4, sy = dy / 4;
        const c1 = (fy + sy) * SIZE + (fx + sx);
        const c2 = (fy + 3 * sy) * SIZE + (fx + 3 * sx);
        captured.push({ idx: c1, piece: b[c1] }, { idx: c2, piece: b[c2] });
        if (b[c1] === BLACK) next.blackCount -= 2; else next.whiteCount -= 2;
        b[c1] = EMPTY; b[c2] = EMPTY;
      } else {
        const c1 = (fy + dy / 2) * SIZE + (fx + dx / 2);
        captured.push({ idx: c1, piece: b[c1] });
        if (b[c1] === BLACK) next.blackCount--; else next.whiteCount--;
        b[c1] = EMPTY;
      }
      next.turn = opponentOf(next.turn);
    }

    const h = computeHash(b, next.turn);
    next.hashHi = h.hi;
    next.hashLo = h.lo;
    return { position: next, captured, winner: getWinner(next) };
  }

  // Evaluate from `pos.turn` perspective
  function evaluate(pos) {
    const myMoves = countMovesForSide(pos.board, pos.turn);
    if (myMoves === 0) return -MATE;
    const oppMoves = countMovesForSide(pos.board, opponentOf(pos.turn));
    if (oppMoves === 0) return MATE - 1;

    // Count distinct movable pieces (stronger than raw jump count in Konane!)
    const b = pos.board;
    const opp = opponentOf(pos.turn);
    let myMobPieces = 0, oppMobPieces = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const i = y * SIZE + x;
        const p = b[i];
        if (p === EMPTY) continue;
        const e = opponentOf(p);
        const canJump =
          (x > 1 && b[i - 1] === e && b[i - 2] === EMPTY) ||
          (x < 4 && b[i + 1] === e && b[i + 2] === EMPTY) ||
          (y > 1 && b[i - 6] === e && b[i - 12] === EMPTY) ||
          (y < 4 && b[i + 6] === e && b[i + 12] === EMPTY);
        if (canJump) {
          if (p === pos.turn) myMobPieces++;
          else oppMobPieces++;
        }
      }
    }

    const matDiff = pos.turn === BLACK ? (pos.blackCount - pos.whiteCount) : (pos.whiteCount - pos.blackCount);
    return (myMoves - oppMoves) * 45 + (myMobPieces - oppMobPieces) * 80 + matDiff * 15;
  }

  // =========================================================
  // Deep Alpha-Beta Engine with Zobrist TT (solves 12-20+ plies easily!)
  // =========================================================
  const TT_BITS = 19;
  const TT_SIZE = 1 << TT_BITS;
  const TT_MASK = TT_SIZE - 1;
  const TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3;

  class KonaneAI {
    constructor() {
      this.ttHi = new Int32Array(TT_SIZE);
      this.ttLo = new Int32Array(TT_SIZE);
      this.ttScore = new Int32Array(TT_SIZE);
      this.ttMove = new Int32Array(TT_SIZE);
      this.ttDepth = new Int8Array(TT_SIZE);
      this.ttFlag = new Uint8Array(TT_SIZE);
      this.nodes = 0;
      this.deadline = 0;
      this.aborted = false;
      this.moveBufs = Array.from({ length: 48 }, () => new Int32Array(64));
      this.scoreBufs = Array.from({ length: 48 }, () => new Int32Array(64));
    }

    clearTT() { this.ttFlag.fill(0); }

    genMoves(pos, ply, ttMove) {
      const b = pos.board, s = pos.turn, opp = opponentOf(s);
      const mBuf = this.moveBufs[ply], sBuf = this.scoreBufs[ply];
      let n = 0;
      const push = (f, t, isDouble) => {
        const mv = f | (t << 6);
        mBuf[n] = mv;
        sBuf[n] = mv === ttMove ? 10000 : (isDouble ? 200 : 100);
        n++;
      };
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const i = y * SIZE + x;
          if (b[i] !== s) continue;
          if (x > 1 && b[i - 1] === opp && b[i - 2] === EMPTY) {
            push(i, i - 2, false);
            if (x > 3 && b[i - 3] === opp && b[i - 4] === EMPTY) push(i, i - 4, true);
          }
          if (x < 4 && b[i + 1] === opp && b[i + 2] === EMPTY) {
            push(i, i + 2, false);
            if (x < 2 && b[i + 3] === opp && b[i + 4] === EMPTY) push(i, i + 4, true);
          }
          if (y > 1 && b[i - 6] === opp && b[i - 12] === EMPTY) {
            push(i, i - 12, false);
            if (y > 3 && b[i - 18] === opp && b[i - 24] === EMPTY) push(i, i - 24, true);
          }
          if (y < 4 && b[i + 6] === opp && b[i + 12] === EMPTY) {
            push(i, i + 12, false);
            if (y < 2 && b[i + 18] === opp && b[i + 24] === EMPTY) push(i, i + 24, true);
          }
        }
      }
      return n;
    }

    doMove(pos, mv) {
      const f = mv & 63, t = (mv >> 6) & 63;
      const b = pos.board, mover = b[f], opp = opponentOf(mover);
      const fx = f % SIZE, fy = (f / SIZE) | 0;
      const tx = t % SIZE, ty = (t / SIZE) | 0;
      const dx = tx - fx, dy = ty - fy;

      b[f] = EMPTY; b[t] = mover;
      pos.hashHi ^= Z_HI[mover * CELLS + f] ^ Z_HI[mover * CELLS + t];
      pos.hashLo ^= Z_LO[mover * CELLS + f] ^ Z_LO[mover * CELLS + t];

      let tok = 0;
      if (Math.abs(dx) === 4 || Math.abs(dy) === 4) {
        const sx = dx / 4, sy = dy / 4;
        const c1 = (fy + sy) * SIZE + (fx + sx);
        const c2 = (fy + 3 * sy) * SIZE + (fx + 3 * sx);
        b[c1] = EMPTY; b[c2] = EMPTY;
        pos.hashHi ^= Z_HI[opp * CELLS + c1] ^ Z_HI[opp * CELLS + c2];
        pos.hashLo ^= Z_LO[opp * CELLS + c1] ^ Z_LO[opp * CELLS + c2];
        if (opp === BLACK) pos.blackCount -= 2; else pos.whiteCount -= 2;
        tok = (2 << 12) | (c1 << 6) | c2;
      } else {
        const c1 = (fy + dy / 2) * SIZE + (fx + dx / 2);
        b[c1] = EMPTY;
        pos.hashHi ^= Z_HI[opp * CELLS + c1];
        pos.hashLo ^= Z_LO[opp * CELLS + c1];
        if (opp === BLACK) pos.blackCount--; else pos.whiteCount--;
        tok = (1 << 12) | (c1 << 6);
      }
      pos.turn = opp;
      pos.hashHi ^= Z_TURN_HI;
      pos.hashLo ^= Z_TURN_LO;
      return tok;
    }

    undoMove(pos, mv, tok) {
      const f = mv & 63, t = (mv >> 6) & 63;
      const b = pos.board, opp = pos.turn, mover = opponentOf(opp);
      const cnt = tok >> 12, c1 = (tok >> 6) & 63, c2 = tok & 63;
      pos.turn = mover;
      pos.hashHi ^= Z_TURN_HI;
      pos.hashLo ^= Z_TURN_LO;

      b[f] = mover; b[t] = EMPTY;
      pos.hashHi ^= Z_HI[mover * CELLS + f] ^ Z_HI[mover * CELLS + t];
      pos.hashLo ^= Z_LO[mover * CELLS + f] ^ Z_LO[mover * CELLS + t];

      b[c1] = opp;
      pos.hashHi ^= Z_HI[opp * CELLS + c1];
      pos.hashLo ^= Z_LO[opp * CELLS + c1];
      if (opp === BLACK) pos.blackCount++; else pos.whiteCount++;
      if (cnt === 2) {
        b[c2] = opp;
        pos.hashHi ^= Z_HI[opp * CELLS + c2];
        pos.hashLo ^= Z_LO[opp * CELLS + c2];
        if (opp === BLACK) pos.blackCount++; else pos.whiteCount++;
      }
    }

    negamax(pos, depth, alpha, beta, ply) {
      this.nodes++;
      if ((this.nodes & 4095) === 0 && this.deadline > 0 && Date.now() >= this.deadline) {
        this.aborted = true; return 0;
      }

      const hi = pos.hashHi, lo = pos.hashLo, origAlpha = alpha;
      const idx = (hi ^ (lo * 31)) & TT_MASK;
      let ttMove = -1;
      if (this.ttFlag[idx] !== 0 && this.ttHi[idx] === hi && this.ttLo[idx] === lo) {
        ttMove = this.ttMove[idx];
        if (this.ttDepth[idx] >= depth && ply > 0) {
          let sc = this.ttScore[idx];
          if (sc > MATE - 100) sc -= ply;
          else if (sc < -MATE + 100) sc += ply;
          const fl = this.ttFlag[idx];
          if (fl === TT_EXACT || (fl === TT_LOWER && sc >= beta) || (fl === TT_UPPER && sc <= alpha)) return sc;
        }
      }

      if (depth <= 0 || ply >= 42) {
        return evaluate(pos);
      }

      const n = this.genMoves(pos, ply, ttMove);
      if (n === 0) return -(MATE - ply);

      const mBuf = this.moveBufs[ply], sBuf = this.scoreBufs[ply];
      let bestMove = mBuf[0], bestScore = -INF;

      for (let i = 0; i < n; i++) {
        // Lazy selection sort
        let bi = i;
        for (let j = i + 1; j < n; j++) if (sBuf[j] > sBuf[bi]) bi = j;
        if (bi !== i) {
          let t = mBuf[i]; mBuf[i] = mBuf[bi]; mBuf[bi] = t;
          t = sBuf[i]; sBuf[i] = sBuf[bi]; sBuf[bi] = t;
        }
        const mv = mBuf[i];
        const tok = this.doMove(pos, mv);
        const sc = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1);
        this.undoMove(pos, mv, tok);
        if (this.aborted) return 0;
        if (sc > bestScore) { bestScore = sc; bestMove = mv; }
        if (sc > alpha) {
          alpha = sc;
          if (alpha >= beta) break;
        }
      }

      let stored = bestScore;
      if (stored > MATE - 100) stored += ply;
      else if (stored < -MATE + 100) stored -= ply;
      this.ttHi[idx] = hi; this.ttLo[idx] = lo;
      this.ttScore[idx] = stored; this.ttMove[idx] = bestMove;
      this.ttDepth[idx] = depth;
      this.ttFlag[idx] = bestScore <= origAlpha ? TT_UPPER : bestScore >= beta ? TT_LOWER : TT_EXACT;
      return bestScore;
    }

    extractPV(pos, maxLen) {
      const pv = [];
      let cur = clonePosition(pos);
      for (let i = 0; i < maxLen; i++) {
        if (cur.phase !== PHASE_PLAY || getWinner(cur) !== 0) break;
        const idx = (cur.hashHi ^ (cur.hashLo * 31)) & TT_MASK;
        if (this.ttFlag[idx] === 0 || this.ttHi[idx] !== cur.hashHi || this.ttLo[idx] !== cur.hashLo) break;
        const mv = this.ttMove[idx];
        const f = mv & 63, t = (mv >> 6) & 63;
        if (!isLegalMove(cur, f, t)) break;
        pv.push({ from: f, to: t, alg: moveToAlg({ from: f, to: t }) });
        cur = makeMoveCopy(cur, f, t).position;
      }
      return pv;
    }

    search(inputPos, options) {
      const opts = options || {};
      const timeLimitMs = opts.timeLimitMs !== undefined ? opts.timeLimitMs : 1500;
      const maxDepth = opts.maxDepth !== undefined ? opts.maxDepth : 24;
      const onProgress = opts.onProgress || null;
      const startTime = Date.now();
      this.nodes = 0;
      this.aborted = false;
      this.deadline = timeLimitMs > 0 ? startTime + timeLimitMs : 0;

      // Opening removal phase: evaluate every legal removal by searching into the game!
      if (inputPos.phase !== PHASE_PLAY) {
        const moves = getLegalMoves(inputPos);
        const scored = moves.map(m => {
          const next = makeMoveCopy(inputPos, m.from, m.to).position;
          let sc = 0;
          if (next.phase === PHASE_PLAY) {
            const r = this.search(next, { timeLimitMs: Math.max(150, Math.floor(timeLimitMs / moves.length)), maxDepth: 10 });
            sc = -r.score;
          } else {
            // Prefer center removals (2,2)/(3,3) for stronger mobility tree
            const x = m.remove % SIZE, y = (m.remove / SIZE) | 0;
            const centerBonus = (x === 2 || x === 3) && (y === 2 || y === 3) ? 100 : 0;
            sc = centerBonus;
          }
          return { mv: m, score: sc };
        }).sort((a, b) => b.score - a.score);
        const best = scored[0];
        return {
          bestMove: best.mv,
          score: best.score,
          depth: inputPos.phase === PHASE_REMOVE_1 ? 1 : 10,
          nodes: this.nodes,
          elapsedMs: Date.now() - startTime,
          nps: 0,
          pv: [{ from: best.mv.from, to: best.mv.to, alg: moveToAlg(best.mv) }],
          mateIn: 0,
          exactNote: inputPos.phase === PHASE_REMOVE_1 ? '开局移除：优先移走中心格' : '开局移除：已评估后续最佳局势',
          topMoves: scored.slice(0, 3).map(r => ({ from: r.mv.from, to: r.mv.to, remove: r.mv.remove, alg: moveToAlg(r.mv), score: r.score }))
        };
      }

      const w = getWinner(inputPos);
      if (w !== 0) {
        return { bestMove: null, score: -MATE, depth: 0, nodes: 0, elapsedMs: 0, pv: [], topMoves: [], gameOver: w };
      }

      const pos = clonePosition(inputPos);
      const rootMoves = getLegalMoves(pos).map(m => ({ mv: m.from | (m.to << 6), from: m.from, to: m.to, score: 0 }));
      let bestMove = rootMoves[0];
      let bestScore = 0;
      let doneDepth = 0;

      for (let depth = 1; depth <= maxDepth; depth++) {
        let alpha = -INF;
        const scores = new Array(rootMoves.length);
        let iterBest = rootMoves[0], iterBestScore = -INF;
        for (let i = 0; i < rootMoves.length; i++) {
          const r = rootMoves[i];
          const tok = this.doMove(pos, r.mv);
          const sc = -this.negamax(pos, depth - 1, -INF, -alpha, 1);
          this.undoMove(pos, r.mv, tok);
          if (this.aborted) break;
          scores[i] = sc;
          if (sc > iterBestScore) { iterBestScore = sc; iterBest = r; }
          if (sc > alpha) alpha = sc;
        }
        if (this.aborted) break;
        bestMove = iterBest;
        bestScore = iterBestScore;
        doneDepth = depth;
        for (let i = 0; i < rootMoves.length; i++) rootMoves[i].score = scores[i];
        rootMoves.sort((a, b) => b.score - a.score);

        const idx = (pos.hashHi ^ (pos.hashLo * 31)) & TT_MASK;
        this.ttHi[idx] = pos.hashHi; this.ttLo[idx] = pos.hashLo;
        this.ttScore[idx] = bestScore; this.ttMove[idx] = bestMove.mv;
        this.ttDepth[idx] = depth; this.ttFlag[idx] = TT_EXACT;

        const elapsedMs = Date.now() - startTime;
        const pv = this.extractPV(pos, 10);
        if (onProgress) {
          onProgress({
            bestMove: { from: bestMove.from, to: bestMove.to },
            score: bestScore,
            depth: doneDepth,
            nodes: this.nodes,
            elapsedMs,
            nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
            pv,
            mateIn: Math.abs(bestScore) > MATE - 100 ? Math.ceil((MATE - Math.abs(bestScore) + 1) / 2) : 0,
            topMoves: rootMoves.slice(0, 3).map(r => ({ from: r.from, to: r.to, alg: moveToAlg(r), score: r.score }))
          });
        }
        if (Math.abs(bestScore) > MATE - 100) break;
        if (timeLimitMs > 0 && elapsedMs > timeLimitMs * 0.65 && depth >= 6) break;
      }

      const elapsedMs = Date.now() - startTime;
      const pv = this.extractPV(pos, 10);
      return {
        bestMove: { from: bestMove.from, to: bestMove.to },
        score: bestScore,
        depth: doneDepth,
        nodes: this.nodes,
        elapsedMs,
        nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
        pv: pv.length ? pv : [{ from: bestMove.from, to: bestMove.to, alg: moveToAlg(bestMove) }],
        mateIn: Math.abs(bestScore) > MATE - 100 ? Math.ceil((MATE - Math.abs(bestScore) + 1) / 2) : 0,
        topMoves: rootMoves.slice(0, 3).map(r => ({ from: r.from, to: r.to, alg: moveToAlg(r), score: r.score }))
      };
    }
  }

  return {
    SIZE, CELLS, EMPTY, BLACK, WHITE,
    PHASE_REMOVE_1, PHASE_REMOVE_2, PHASE_PLAY,
    MATE,
    createInitialBoard, createPosition, clonePosition,
    positionToString, parsePositionString,
    getLegalMoves, isLegalMove, makeMoveCopy, getWinner,
    opponentOf, idxToAlg, moveToAlg,
    KonaneAI
  };
});
