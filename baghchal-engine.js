(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BaghChalEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Exact rules from Bannerlord SandBox.BoardGames.BoardGameBaghChal
  // 5x5 grid; orthogonal moves everywhere, diagonal moves ONLY when (x+y)%2 === 0
  // 4 Tigers at corners; 20 Goats in reserve (Goats ALWAYS move first)
  // Tigers win when 5 Goats captured; Goats win when all 4 Tigers have 0 legal moves
  const SIZE = 5;
  const CELLS = 25;
  const EMPTY = 0;
  const GOAT = 1;  // Player 1 (moves first)
  const TIGER = 2; // Player 2

  const INF = 1000000;
  const MATE = 900000;

  // Precompute legal slide & jump adjacency lists for every tile
  const SLIDE_ADJ = Array.from({ length: CELLS }, () => []);
  const JUMP_ADJ = Array.from({ length: CELLS }, () => []); // { mid, to }
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      if (((x + y) & 1) === 0) {
        dirs.push([1, 1], [1, -1], [-1, 1], [-1, -1]);
      }
      for (const [dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < SIZE && ny >= 0 && ny < SIZE) {
          SLIDE_ADJ[i].push(ny * SIZE + nx);
        }
        const jx = x + 2 * dx, jy = y + 2 * dy;
        if (jx >= 0 && jx < SIZE && jy >= 0 && jy < SIZE) {
          JUMP_ADJ[i].push({ mid: (y + dy) * SIZE + (x + dx), to: jy * SIZE + jx });
        }
      }
    }
  }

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
  const rng = mulberry32(0xb494c4a1);
  const Z_HI = new Int32Array(3 * CELLS);
  const Z_LO = new Int32Array(3 * CELLS);
  for (let p = 1; p <= 2; p++) {
    for (let i = 0; i < CELLS; i++) {
      Z_HI[p * CELLS + i] = rng() | 0;
      Z_LO[p * CELLS + i] = rng() | 0;
    }
  }
  const Z_HAND_HI = new Int32Array(21);
  const Z_HAND_LO = new Int32Array(21);
  for (let h = 0; h <= 20; h++) {
    Z_HAND_HI[h] = rng() | 0;
    Z_HAND_LO[h] = rng() | 0;
  }
  const Z_TURN_HI = rng() | 0;
  const Z_TURN_LO = rng() | 0;

  function opponentOf(side) { return side === GOAT ? TIGER : GOAT; }
  function idxToAlg(idx) { return String.fromCharCode(65 + (idx % SIZE)) + (((idx / SIZE) | 0) + 1); }
  function moveToAlg(m) {
    if (m.place !== undefined || m.from === -1) return `落子 ${idxToAlg(m.to)}`;
    return `${idxToAlg(m.from)} → ${idxToAlg(m.to)}`;
  }

  function createInitialBoard() {
    const b = new Uint8Array(CELLS);
    b[0] = TIGER;
    b[4] = TIGER;
    b[20] = TIGER;
    b[24] = TIGER;
    return b;
  }

  function computeHash(board, turn, goatsInHand) {
    let hi = Z_HAND_HI[goatsInHand], lo = Z_HAND_LO[goatsInHand];
    for (let i = 0; i < CELLS; i++) {
      const p = board[i];
      if (p) { hi ^= Z_HI[p * CELLS + i]; lo ^= Z_LO[p * CELLS + i]; }
    }
    if (turn === TIGER) { hi ^= Z_TURN_HI; lo ^= Z_TURN_LO; }
    return { hi, lo };
  }

  function createPosition(board, turn, goatsInHand, goatsCaptured) {
    const b = board ? new Uint8Array(board) : createInitialBoard();
    const t = turn || GOAT;
    const gh = goatsInHand !== undefined ? goatsInHand : 20;
    const gc = goatsCaptured !== undefined ? goatsCaptured : 0;
    const h = computeHash(b, t, gh);
    return { board: b, turn: t, goatsInHand: gh, goatsCaptured: gc, hashHi: h.hi, hashLo: h.lo };
  }

  function clonePosition(pos) {
    return {
      board: new Uint8Array(pos.board),
      turn: pos.turn,
      goatsInHand: pos.goatsInHand,
      goatsCaptured: pos.goatsCaptured,
      hashHi: pos.hashHi,
      hashLo: pos.hashLo
    };
  }

  function positionToString(pos) {
    let s = (pos.turn === GOAT ? 'G' : 'T') + ':' + pos.goatsInHand + ':' + pos.goatsCaptured + ':';
    for (let i = 0; i < CELLS; i++) s += pos.board[i];
    return s;
  }

  function parsePositionString(str) {
    const parts = str.trim().split(':');
    if (parts.length !== 4 || parts[3].length !== CELLS) return null;
    const turn = parts[0] === 'T' ? TIGER : GOAT;
    const gh = parseInt(parts[1], 10);
    const gc = parseInt(parts[2], 10);
    const b = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      const v = parts[3].charCodeAt(i) - 48;
      if (v < 0 || v > 2) return null;
      b[i] = v;
    }
    return createPosition(b, turn, gh, gc);
  }

  function countTigerMoves(board) {
    let total = 0, stuck = 0;
    for (let i = 0; i < CELLS; i++) {
      if (board[i] !== TIGER) continue;
      let m = 0;
      const slides = SLIDE_ADJ[i];
      for (let j = 0; j < slides.length; j++) if (board[slides[j]] === EMPTY) m++;
      const jumps = JUMP_ADJ[i];
      for (let j = 0; j < jumps.length; j++) {
        if (board[jumps[j].mid] === GOAT && board[jumps[j].to] === EMPTY) m++;
      }
      total += m;
      if (m === 0) stuck++;
    }
    return { total, stuck };
  }

  function getLegalMoves(pos, side) {
    const s = side || pos.turn;
    const b = pos.board;
    const moves = [];
    if (s === GOAT) {
      if (pos.goatsInHand > 0) {
        for (let i = 0; i < CELLS; i++) {
          if (b[i] === EMPTY) moves.push({ from: -1, to: i, place: i });
        }
      } else {
        for (let i = 0; i < CELLS; i++) {
          if (b[i] !== GOAT) continue;
          const slides = SLIDE_ADJ[i];
          for (let j = 0; j < slides.length; j++) {
            const to = slides[j];
            if (b[to] === EMPTY) moves.push({ from: i, to });
          }
        }
      }
    } else {
      for (let i = 0; i < CELLS; i++) {
        if (b[i] !== TIGER) continue;
        const slides = SLIDE_ADJ[i];
        for (let j = 0; j < slides.length; j++) {
          const to = slides[j];
          if (b[to] === EMPTY) moves.push({ from: i, to });
        }
        const jumps = JUMP_ADJ[i];
        for (let j = 0; j < jumps.length; j++) {
          const jp = jumps[j];
          if (b[jp.mid] === GOAT && b[jp.to] === EMPTY) moves.push({ from: i, to: jp.to, capture: jp.mid });
        }
      }
    }
    return moves;
  }

  function isLegalMove(pos, from, to) {
    return getLegalMoves(pos).some(m => m.from === from && m.to === to);
  }

  function getWinner(pos) {
    if (pos.goatsCaptured >= 5) return TIGER;
    const tm = countTigerMoves(pos.board);
    if (tm.total === 0) return GOAT;
    if (pos.turn === GOAT && pos.goatsInHand === 0 && getLegalMoves(pos, GOAT).length === 0) return TIGER;
    return 0;
  }

  function makeMoveCopy(pos, from, to) {
    const next = clonePosition(pos);
    const b = next.board;
    const captured = [];

    if (from === -1) {
      b[to] = GOAT;
      next.goatsInHand--;
    } else {
      const mover = b[from];
      b[from] = EMPTY;
      b[to] = mover;
      if (mover === TIGER) {
        const fx = from % SIZE, fy = (from / SIZE) | 0;
        const tx = to % SIZE, ty = (to / SIZE) | 0;
        if (Math.abs(tx - fx) === 2 || Math.abs(ty - fy) === 2) {
          const mid = ((fy + ty) >> 1) * SIZE + ((fx + tx) >> 1);
          captured.push({ idx: mid, piece: GOAT });
          b[mid] = EMPTY;
          next.goatsCaptured++;
        }
      }
    }
    next.turn = opponentOf(next.turn);
    const h = computeHash(b, next.turn, next.goatsInHand);
    next.hashHi = h.hi;
    next.hashLo = h.lo;
    return { position: next, captured, winner: getWinner(next) };
  }

  // Evaluation from `pos.turn` perspective
  function evaluate(pos) {
    if (pos.goatsCaptured >= 5) return pos.turn === TIGER ? MATE : -MATE;
    const tm = countTigerMoves(pos.board);
    if (tm.total === 0) return pos.turn === GOAT ? MATE : -MATE;

    const b = pos.board;
    // Count threatened goats (can be jumped right now on Tiger's turn)
    let threatJumps = 0;
    let tigerCenter = 0;
    for (let i = 0; i < CELLS; i++) {
      if (b[i] !== TIGER) continue;
      const jumps = JUMP_ADJ[i];
      for (let j = 0; j < jumps.length; j++) {
        if (b[jumps[j].mid] === GOAT && b[jumps[j].to] === EMPTY) threatJumps++;
      }
      const x = i % SIZE, y = (i / SIZE) | 0;
      tigerCenter += 4 - (Math.abs(x - 2) + Math.abs(y - 2));
    }

    // Score from TIGER's perspective (positive = good for Tigers)
    let tigerScore = pos.goatsCaptured * 1200;
    tigerScore -= tm.stuck * 260;
    tigerScore += tm.total * 28;
    tigerScore += threatJumps * (pos.turn === TIGER ? 420 : 120);
    tigerScore += tigerCenter * 10;

    // Slight edge/safety bonus for Goats forming connected walls
    let goatSafety = 0;
    for (let i = 0; i < CELLS; i++) {
      if (b[i] !== GOAT) continue;
      const x = i % SIZE, y = (i / SIZE) | 0;
      if (x === 0 || x === 4 || y === 0 || y === 4) goatSafety += 10;
      const slides = SLIDE_ADJ[i];
      for (let j = 0; j < slides.length; j++) {
        if (b[slides[j]] === GOAT) goatSafety += 3;
      }
    }
    tigerScore -= goatSafety;

    return pos.turn === TIGER ? tigerScore : -tigerScore;
  }

  // =========================================================
  // Alpha-Beta Engine with Zobrist TT
  // =========================================================
  const TT_BITS = 19;
  const TT_SIZE = 1 << TT_BITS;
  const TT_MASK = TT_SIZE - 1;
  const TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3;

  class BaghChalAI {
    constructor() {
      this.ttHi = new Int32Array(TT_SIZE);
      this.ttLo = new Int32Array(TT_SIZE);
      this.ttScore = new Int32Array(TT_SIZE);
      this.ttMove = new Int32Array(TT_SIZE);
      this.ttDepth = new Int8Array(TT_SIZE);
      this.ttFlag = new Uint8Array(TT_SIZE);
      this.moveBufs = Array.from({ length: 40 }, () => new Int32Array(64));
      this.scoreBufs = Array.from({ length: 40 }, () => new Int32Array(64));
      this.nodes = 0;
      this.deadline = 0;
      this.aborted = false;
      this.repMap = new Map();
    }

    clearTT() { this.ttFlag.fill(0); }

    encodeMove(from, to) { return ((from + 1) & 31) | ((to & 31) << 5); }
    decodeFrom(mv) { return (mv & 31) - 1; }
    decodeTo(mv) { return (mv >> 5) & 31; }

    genMoves(pos, ply, ttMove) {
      const b = pos.board, s = pos.turn;
      const mBuf = this.moveBufs[ply], sBuf = this.scoreBufs[ply];
      let n = 0;
      if (s === GOAT) {
        if (pos.goatsInHand > 0) {
          for (let i = 0; i < CELLS; i++) {
            if (b[i] !== EMPTY) continue;
            const mv = this.encodeMove(-1, i);
            let sc = mv === ttMove ? 100000 : 0;
            // Prioritize edge/safe placements slightly
            const x = i % SIZE, y = (i / SIZE) | 0;
            if (x === 0 || x === 4 || y === 0 || y === 4) sc += 20;
            mBuf[n] = mv; sBuf[n] = sc; n++;
          }
        } else {
          for (let i = 0; i < CELLS; i++) {
            if (b[i] !== GOAT) continue;
            const slides = SLIDE_ADJ[i];
            for (let j = 0; j < slides.length; j++) {
              const to = slides[j];
              if (b[to] !== EMPTY) continue;
              const mv = this.encodeMove(i, to);
              mBuf[n] = mv; sBuf[n] = mv === ttMove ? 100000 : 10; n++;
            }
          }
        }
      } else {
        for (let i = 0; i < CELLS; i++) {
          if (b[i] !== TIGER) continue;
          const jumps = JUMP_ADJ[i];
          for (let j = 0; j < jumps.length; j++) {
            const jp = jumps[j];
            if (b[jp.mid] === GOAT && b[jp.to] === EMPTY) {
              const mv = this.encodeMove(i, jp.to);
              mBuf[n] = mv; sBuf[n] = mv === ttMove ? 100000 : 50000; n++;
            }
          }
          const slides = SLIDE_ADJ[i];
          for (let j = 0; j < slides.length; j++) {
            const to = slides[j];
            if (b[to] !== EMPTY) continue;
            const mv = this.encodeMove(i, to);
            mBuf[n] = mv; sBuf[n] = mv === ttMove ? 100000 : 10; n++;
          }
        }
      }
      return n;
    }

    doMove(pos, mv) {
      const f = this.decodeFrom(mv), t = this.decodeTo(mv);
      const b = pos.board;
      let tok = -1;
      if (f === -1) {
        b[t] = GOAT;
        pos.hashHi ^= Z_HAND_HI[pos.goatsInHand] ^ Z_HAND_HI[pos.goatsInHand - 1] ^ Z_HI[GOAT * CELLS + t];
        pos.hashLo ^= Z_HAND_LO[pos.goatsInHand] ^ Z_HAND_LO[pos.goatsInHand - 1] ^ Z_LO[GOAT * CELLS + t];
        pos.goatsInHand--;
      } else {
        const mover = b[f];
        b[f] = EMPTY; b[t] = mover;
        pos.hashHi ^= Z_HI[mover * CELLS + f] ^ Z_HI[mover * CELLS + t];
        pos.hashLo ^= Z_LO[mover * CELLS + f] ^ Z_LO[mover * CELLS + t];
        if (mover === TIGER) {
          const fx = f % SIZE, fy = (f / SIZE) | 0;
          const tx = t % SIZE, ty = (t / SIZE) | 0;
          if (Math.abs(tx - fx) === 2 || Math.abs(ty - fy) === 2) {
            const mid = ((fy + ty) >> 1) * SIZE + ((fx + tx) >> 1);
            b[mid] = EMPTY;
            pos.goatsCaptured++;
            pos.hashHi ^= Z_HI[GOAT * CELLS + mid];
            pos.hashLo ^= Z_LO[GOAT * CELLS + mid];
            tok = mid;
          }
        }
      }
      pos.turn = opponentOf(pos.turn);
      pos.hashHi ^= Z_TURN_HI; pos.hashLo ^= Z_TURN_LO;
      return tok;
    }

    undoMove(pos, mv, tok) {
      const f = this.decodeFrom(mv), t = this.decodeTo(mv);
      const b = pos.board;
      pos.turn = opponentOf(pos.turn);
      pos.hashHi ^= Z_TURN_HI; pos.hashLo ^= Z_TURN_LO;
      if (f === -1) {
        b[t] = EMPTY;
        pos.goatsInHand++;
        pos.hashHi ^= Z_HAND_HI[pos.goatsInHand] ^ Z_HAND_HI[pos.goatsInHand - 1] ^ Z_HI[GOAT * CELLS + t];
        pos.hashLo ^= Z_HAND_LO[pos.goatsInHand] ^ Z_HAND_LO[pos.goatsInHand - 1] ^ Z_LO[GOAT * CELLS + t];
      } else {
        const mover = b[t];
        b[f] = mover; b[t] = EMPTY;
        pos.hashHi ^= Z_HI[mover * CELLS + f] ^ Z_HI[mover * CELLS + t];
        pos.hashLo ^= Z_LO[mover * CELLS + f] ^ Z_LO[mover * CELLS + t];
        if (tok >= 0) {
          b[tok] = GOAT;
          pos.goatsCaptured--;
          pos.hashHi ^= Z_HI[GOAT * CELLS + tok];
          pos.hashLo ^= Z_LO[GOAT * CELLS + tok];
        }
      }
    }

    negamax(pos, depth, alpha, beta, ply) {
      this.nodes++;
      if ((this.nodes & 2047) === 0 && this.deadline > 0 && Date.now() >= this.deadline) {
        this.aborted = true; return 0;
      }

      if (pos.goatsCaptured >= 5) return pos.turn === TIGER ? MATE - ply : -(MATE - ply);
      if (ply > 0 && this.repMap.size > 0 && (this.repMap.get(pos.hashHi + ',' + pos.hashLo) || 0) >= 2) {
        return -40;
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

      if (depth <= 0 || ply >= 34) {
        return evaluate(pos);
      }

      const n = this.genMoves(pos, ply, ttMove);
      if (n === 0) return -(MATE - ply);

      const mBuf = this.moveBufs[ply], sBuf = this.scoreBufs[ply];
      let bestMove = mBuf[0], bestScore = -INF;
      for (let i = 0; i < n; i++) {
        let bi = i;
        for (let j = i + 1; j < n; j++) if (sBuf[j] > sBuf[bi]) bi = j;
        if (bi !== i) {
          let t = mBuf[i]; mBuf[i] = mBuf[bi]; mBuf[bi] = t;
          t = sBuf[i]; sBuf[i] = sBuf[bi]; sBuf[bi] = t;
        }
        const mv = mBuf[i];
        const tok = this.doMove(pos, mv);
        let sc;
        if (i === 0) sc = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1);
        else {
          sc = -this.negamax(pos, depth - 1, -alpha - 1, -alpha, ply + 1);
          if (sc > alpha && sc < beta && !this.aborted) {
            sc = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1);
          }
        }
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
      const seen = new Set();
      for (let i = 0; i < maxLen; i++) {
        const k = cur.hashHi + ',' + cur.hashLo;
        if (seen.has(k) || getWinner(cur) !== 0) break;
        seen.add(k);
        const idx = (cur.hashHi ^ (cur.hashLo * 31)) & TT_MASK;
        if (this.ttFlag[idx] === 0 || this.ttHi[idx] !== cur.hashHi || this.ttLo[idx] !== cur.hashLo) break;
        const mv = this.ttMove[idx];
        const f = this.decodeFrom(mv), t = this.decodeTo(mv);
        if (!isLegalMove(cur, f, t)) break;
        pv.push({ from: f, to: t, alg: moveToAlg({ from: f, to: t }) });
        cur = makeMoveCopy(cur, f, t).position;
      }
      return pv;
    }

    search(inputPos, options) {
      const opts = options || {};
      const timeLimitMs = opts.timeLimitMs !== undefined ? opts.timeLimitMs : 1500;
      const maxDepth = opts.maxDepth !== undefined ? opts.maxDepth : 14;
      const onProgress = opts.onProgress || null;
      const startTime = Date.now();
      this.nodes = 0;
      this.aborted = false;
      this.deadline = timeLimitMs > 0 ? startTime + timeLimitMs : 0;
      this.repMap.clear();
      if (opts.historyHashes) {
        for (const h of opts.historyHashes) this.repMap.set(h, (this.repMap.get(h) || 0) + 1);
      }

      const w = getWinner(inputPos);
      if (w !== 0) return { bestMove: null, score: w === inputPos.turn ? MATE : -MATE, depth: 0, nodes: 0, elapsedMs: 0, pv: [], topMoves: [], gameOver: w };

      const pos = clonePosition(inputPos);
      const rootMoves = getLegalMoves(pos).map(m => ({ mv: this.encodeMove(m.from, m.to), from: m.from, to: m.to, place: m.place, score: 0 }));
      let bestMove = rootMoves[0], bestScore = 0, doneDepth = 0;

      for (let depth = 1; depth <= maxDepth; depth++) {
        let alpha = -INF, iterBest = rootMoves[0], iterBestScore = -INF;
        const scores = new Array(rootMoves.length);
        for (let i = 0; i < rootMoves.length; i++) {
          const r = rootMoves[i];
          const tok = this.doMove(pos, r.mv);
          let sc = -this.negamax(pos, depth - 1, -INF, -alpha, 1);
          this.undoMove(pos, r.mv, tok);
          if (this.aborted) break;
          if (this.repMap.size > 0) {
            const nxt = makeMoveCopy(pos, r.from, r.to).position;
            const cnt = this.repMap.get(nxt.hashHi + ',' + nxt.hashLo) || 0;
            if (cnt >= 1 && Math.abs(sc) < MATE - 100) sc -= cnt * 50;
          }
          scores[i] = sc;
          if (sc > iterBestScore) { iterBestScore = sc; iterBest = r; }
          if (sc > alpha) alpha = sc;
        }
        if (this.aborted) break;
        bestMove = iterBest; bestScore = iterBestScore; doneDepth = depth;
        for (let i = 0; i < rootMoves.length; i++) rootMoves[i].score = scores[i];
        rootMoves.sort((a, b) => b.score - a.score);

        const idx = (pos.hashHi ^ (pos.hashLo * 31)) & TT_MASK;
        this.ttHi[idx] = pos.hashHi; this.ttLo[idx] = pos.hashLo;
        this.ttScore[idx] = bestScore; this.ttMove[idx] = bestMove.mv;
        this.ttDepth[idx] = depth; this.ttFlag[idx] = TT_EXACT;

        const elapsedMs = Date.now() - startTime;
        const pv = this.extractPV(pos, 8);
        if (onProgress) {
          onProgress({
            bestMove: { from: bestMove.from, to: bestMove.to, place: bestMove.place },
            score: bestScore, depth: doneDepth, nodes: this.nodes, elapsedMs,
            nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
            pv,
            mateIn: Math.abs(bestScore) > MATE - 100 ? Math.ceil((MATE - Math.abs(bestScore) + 1) / 2) : 0,
            topMoves: rootMoves.slice(0, 3).map(r => ({ from: r.from, to: r.to, place: r.place, alg: moveToAlg(r), score: r.score }))
          });
        }
        if (Math.abs(bestScore) > MATE - 100) break;
        if (timeLimitMs > 0 && elapsedMs > timeLimitMs * 0.65 && depth >= 4) break;
      }

      const elapsedMs = Date.now() - startTime;
      const pv = this.extractPV(pos, 8);
      return {
        bestMove: { from: bestMove.from, to: bestMove.to, place: bestMove.place },
        score: bestScore, depth: doneDepth, nodes: this.nodes, elapsedMs,
        nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
        pv: pv.length ? pv : [{ from: bestMove.from, to: bestMove.to, alg: moveToAlg(bestMove) }],
        mateIn: Math.abs(bestScore) > MATE - 100 ? Math.ceil((MATE - Math.abs(bestScore) + 1) / 2) : 0,
        topMoves: rootMoves.slice(0, 3).map(r => ({ from: r.from, to: r.to, place: r.place, alg: moveToAlg(r), score: r.score }))
      };
    }
  }

  return {
    SIZE, CELLS, EMPTY, GOAT, TIGER, MATE,
    SLIDE_ADJ, JUMP_ADJ,
    createInitialBoard, createPosition, clonePosition,
    positionToString, parsePositionString,
    getLegalMoves, isLegalMove, makeMoveCopy, getWinner,
    countTigerMoves, opponentOf, idxToAlg, moveToAlg,
    BaghChalAI
  };
});
