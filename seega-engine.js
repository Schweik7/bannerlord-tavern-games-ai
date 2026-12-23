(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SeegaEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Exact rules from Bannerlord SandBox.BoardGames.BoardGameSeega
  // 5x5 grid, center tile (2,2) index 12 is obstructed during placement & immune to capture
  // Preplaced: P1 (BLACK) at (0,2)=10, (4,2)=14; P2 (WHITE) at (2,0)=2, (2,4)=22
  // Each player places 10 more pieces (2 per turn) -> 12+12=24 pieces on board
  const SIZE = 5;
  const CELLS = 25;
  const CENTER = 12; // (2,2)
  const EMPTY = 0;
  const BLACK = 1; // Player 1 (starts first)
  const WHITE = 2; // Player 2

  const PHASE_PLACE = 0;
  const PHASE_PLAY = 1;
  const PHASE_REMOVE_BLOCKER = 2;

  const INF = 1000000;
  const MATE = 900000;

  // Center-weighted value table matching Bannerlord + capture tactics
  const PST = new Int16Array([
    10, 14, 18, 14, 10,
    14, 22, 26, 22, 14,
    18, 26, 55, 26, 18,
    14, 22, 26, 22, 14,
    10, 14, 18, 14, 10
  ]);

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
  }
  const rng = mulberry32(0x5ee9a202);
  const Z_HI = new Int32Array(3 * CELLS);
  const Z_LO = new Int32Array(3 * CELLS);
  for (let p = 1; p <= 2; p++) {
    for (let i = 0; i < CELLS; i++) { Z_HI[p * CELLS + i] = rng() | 0; Z_LO[p * CELLS + i] = rng() | 0; }
  }
  const Z_TURN_HI = rng() | 0, Z_TURN_LO = rng() | 0;

  function opponentOf(side) { return side === BLACK ? WHITE : BLACK; }
  function idxToAlg(idx) { return String.fromCharCode(65 + (idx % SIZE)) + (((idx / SIZE) | 0) + 1); }
  function moveToAlg(m) {
    if (m.remove !== undefined) return `移障 ${idxToAlg(m.remove)}`;
    if (m.from === -1) return `落子 ${idxToAlg(m.to)}`;
    return `${idxToAlg(m.from)} → ${idxToAlg(m.to)}`;
  }

  function createInitialBoard() {
    const b = new Uint8Array(CELLS);
    b[10] = BLACK; b[14] = BLACK; // (0,2), (4,2)
    b[2] = WHITE;  b[22] = WHITE; // (2,0), (2,4)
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

  function createPosition(board, turn, phase, bHand, wHand, placeLeft, chainPawn, prevIdx) {
    const b = board ? new Uint8Array(board) : createInitialBoard();
    const t = turn || BLACK;
    const bh = bHand !== undefined ? bHand : 10;
    const wh = wHand !== undefined ? wHand : 10;
    let bc = 0, wc = 0;
    for (let i = 0; i < CELLS; i++) { if (b[i] === BLACK) bc++; else if (b[i] === WHITE) wc++; }
    const ph = phase !== undefined ? phase : (bh + wh > 0 ? PHASE_PLACE : PHASE_PLAY);
    const pl = placeLeft !== undefined ? placeLeft : 2;
    const h = computeHash(b, t);
    return {
      board: b, turn: t, phase: ph,
      blackInHand: bh, whiteInHand: wh,
      blackCount: bc, whiteCount: wc,
      placeLeft: pl,
      chainPawn: chainPawn !== undefined ? chainPawn : -1,
      prevFrom: prevIdx !== undefined ? prevIdx : -1,
      barrierWinner: 0,
      hashHi: h.hi, hashLo: h.lo
    };
  }

  function clonePosition(pos) {
    return {
      board: new Uint8Array(pos.board),
      turn: pos.turn, phase: pos.phase,
      blackInHand: pos.blackInHand, whiteInHand: pos.whiteInHand,
      blackCount: pos.blackCount, whiteCount: pos.whiteCount,
      placeLeft: pos.placeLeft, chainPawn: pos.chainPawn,
      prevFrom: pos.prevFrom, barrierWinner: pos.barrierWinner,
      hashHi: pos.hashHi, hashLo: pos.hashLo
    };
  }

  function positionToString(pos) {
    let s = (pos.turn === BLACK ? 'B' : 'W') + `:${pos.phase}:${pos.blackInHand}:${pos.whiteInHand}:${pos.placeLeft}:${pos.chainPawn}:${pos.prevFrom}:`;
    for (let i = 0; i < CELLS; i++) s += pos.board[i];
    return s;
  }

  function parsePositionString(str) {
    const parts = str.trim().split(':');
    if (parts.length !== 8 || parts[7].length !== CELLS) return null;
    const turn = parts[0] === 'W' ? WHITE : BLACK;
    const b = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      const v = parts[7].charCodeAt(i) - 48;
      if (v < 0 || v > 2) return null;
      b[i] = v;
    }
    return createPosition(b, turn, +parts[1], +parts[2], +parts[3], +parts[4], +parts[5], +parts[6]);
  }

  function checkCapturesAt(board, to, mover, mutate) {
    const x = to % SIZE, y = (to / SIZE) | 0;
    const opp = opponentOf(mover);
    const caps = [];
    if (x > 1 && to - 1 !== CENTER && board[to - 1] === opp && board[to - 2] === mover) caps.push(to - 1);
    if (x < 3 && to + 1 !== CENTER && board[to + 1] === opp && board[to + 2] === mover) caps.push(to + 1);
    if (y > 1 && to - 5 !== CENTER && board[to - 5] === opp && board[to - 10] === mover) caps.push(to - 5);
    if (y < 3 && to + 5 !== CENTER && board[to + 5] === opp && board[to + 10] === mover) caps.push(to + 5);
    if (mutate) for (const idx of caps) board[idx] = EMPTY;
    return caps;
  }

  function checkBarrierWinner(board, movedTo) {
    const x = movedTo % SIZE, y = (movedTo / SIZE) | 0;
    const checkLine = (isHor, posIdx) => {
      const first = board[isHor ? posIdx * SIZE : posIdx];
      if (first === EMPTY) return 0;
      for (let k = 1; k < SIZE; k++) {
        if (board[isHor ? posIdx * SIZE + k : k * SIZE + posIdx] !== first) return 0;
      }
      const opp = opponentOf(first);
      let hasAbove = false, hasBelow = false;
      for (let i = 0; i < CELLS; i++) {
        if (board[i] !== opp) continue;
        const c = isHor ? ((i / SIZE) | 0) : (i % SIZE);
        if (c > posIdx) hasAbove = true;
        if (c < posIdx) hasBelow = true;
      }
      if (hasAbove && hasBelow) return 0;
      let bc = 0, wc = 0;
      for (let i = 0; i < CELLS; i++) { if (board[i] === BLACK) bc++; else if (board[i] === WHITE) wc++; }
      return bc > wc ? BLACK : wc > bc ? WHITE : 3; // 3 = draw
    };
    if (x > 0 && x < 4) { const w = checkLine(false, x); if (w) return w; }
    if (y > 0 && y < 4) { const w = checkLine(true, y); if (w) return w; }
    return 0;
  }

  function getAdjacentSlides(board, idx, forbidIdx) {
    const x = idx % SIZE, y = (idx / SIZE) | 0;
    const out = [];
    if (x > 0 && board[idx - 1] === EMPTY && idx - 1 !== forbidIdx) out.push(idx - 1);
    if (x < 4 && board[idx + 1] === EMPTY && idx + 1 !== forbidIdx) out.push(idx + 1);
    if (y > 0 && board[idx - 5] === EMPTY && idx - 5 !== forbidIdx) out.push(idx - 5);
    if (y < 4 && board[idx + 5] === EMPTY && idx + 5 !== forbidIdx) out.push(idx + 5);
    return out;
  }

  function getLegalMoves(pos, side) {
    const s = side || pos.turn;
    const b = pos.board;
    const moves = [];

    if (pos.phase === PHASE_PLACE) {
      for (let i = 0; i < CELLS; i++) {
        if (i !== CENTER && b[i] === EMPTY) moves.push({ from: -1, to: i, place: i });
      }
      return moves;
    }

    if (pos.phase === PHASE_REMOVE_BLOCKER) {
      const opp = opponentOf(s);
      for (let i = 0; i < CELLS; i++) {
        if (b[i] === opp && i !== CENTER) {
          // Verify removing `i` gives side `s` at least one move
          b[i] = EMPTY;
          let ok = false;
          for (let j = 0; j < CELLS; j++) {
            if (b[j] === s && getAdjacentSlides(b, j, -1).length > 0) { ok = true; break; }
          }
          b[i] = opp;
          if (ok) moves.push({ from: i, to: i, remove: i });
        }
      }
      return moves;
    }

    // Play phase (if in bonus chain capture, only that pawn can move!)
    if (pos.chainPawn >= 0) {
      const i = pos.chainPawn;
      const slides = getAdjacentSlides(b, i, pos.prevFrom);
      for (const to of slides) moves.push({ from: i, to });
      return moves;
    }

    for (let i = 0; i < CELLS; i++) {
      if (b[i] !== s) continue;
      const slides = getAdjacentSlides(b, i, -1);
      for (const to of slides) moves.push({ from: i, to });
    }
    return moves;
  }

  function getWinner(pos) {
    if (pos.barrierWinner) return pos.barrierWinner;
    if (pos.phase === PHASE_PLACE) return 0;
    if (pos.blackCount <= 1) return WHITE;
    if (pos.whiteCount <= 1) return BLACK;
    return 0;
  }

  function isLegalMove(pos, from, to) {
    return getLegalMoves(pos).some(m => m.from === from && m.to === to);
  }

  function makeMoveCopy(pos, from, to) {
    const next = clonePosition(pos);
    const b = next.board;
    const captured = [];

    if (next.phase === PHASE_PLACE) {
      b[to] = next.turn;
      if (next.turn === BLACK) { next.blackInHand--; next.blackCount++; }
      else { next.whiteInHand--; next.whiteCount++; }
      next.placeLeft--;
      if (next.placeLeft <= 0) {
        next.turn = opponentOf(next.turn);
        next.placeLeft = 2;
      }
      if (next.blackInHand === 0 && next.whiteInHand === 0) {
        next.phase = PHASE_PLAY;
        next.placeLeft = 0;
        next.turn = BLACK; // After placement ends, play resumes cleanly
        if (getLegalMoves(next, next.turn).length === 0) next.phase = PHASE_REMOVE_BLOCKER;
      }
    } else if (next.phase === PHASE_REMOVE_BLOCKER) {
      const opp = opponentOf(next.turn);
      captured.push({ idx: from, piece: opp });
      b[from] = EMPTY;
      if (opp === BLACK) next.blackCount--; else next.whiteCount--;
      next.phase = PHASE_PLAY;
      next.chainPawn = -1;
      next.prevFrom = -1;
    } else {
      const mover = b[from];
      b[from] = EMPTY;
      b[to] = mover;
      const caps = checkCapturesAt(b, to, mover, true);
      for (const idx of caps) {
        captured.push({ idx, piece: opponentOf(mover) });
        if (mover === BLACK) next.whiteCount--; else next.blackCount--;
      }
      const bw = checkBarrierWinner(b, to);
      if (bw) next.barrierWinner = bw;

      // Check bonus chain capture with same pawn
      let canChain = false;
      if (caps.length > 0 && !bw && next.blackCount > 1 && next.whiteCount > 1) {
        const slides = getAdjacentSlides(b, to, from);
        for (const sTo of slides) {
          b[to] = EMPTY; b[sTo] = mover;
          const more = checkCapturesAt(b, sTo, mover, false);
          b[sTo] = EMPTY; b[to] = mover;
          if (more.length > 0) { canChain = true; break; }
        }
      }
      if (canChain) {
        next.chainPawn = to;
        next.prevFrom = from;
      } else {
        next.chainPawn = -1;
        next.prevFrom = -1;
        next.turn = opponentOf(next.turn);
        if (getWinner(next) === 0 && getLegalMoves(next, next.turn).length === 0) {
          next.phase = PHASE_REMOVE_BLOCKER;
        }
      }
    }

    const h = computeHash(b, next.turn);
    next.hashHi = h.hi; next.hashLo = h.lo;
    return { position: next, captured, winner: getWinner(next) };
  }

  // Evaluation from `pos.turn` perspective
  function evaluate(pos) {
    const w = getWinner(pos);
    if (w === 3) return 0;
    if (w !== 0) return w === pos.turn ? MATE : -MATE;

    const b = pos.board;
    const me = pos.turn, opp = opponentOf(me);
    let score = (me === BLACK ? pos.blackCount - pos.whiteCount : pos.whiteCount - pos.blackCount) * 260;

    // Positional + capture-threat / vulnerability awareness
    for (let i = 0; i < CELLS; i++) {
      const p = b[i];
      if (!p) continue;
      const sign = p === me ? 1 : -1;
      score += sign * PST[i];
      const x = i % SIZE, y = (i / SIZE) | 0;
      let myAdj = 0, oppAdj = 0;
      if (x > 0) { if (b[i - 1] === p) myAdj++; else if (b[i - 1] !== EMPTY) oppAdj++; }
      if (x < 4) { if (b[i + 1] === p) myAdj++; else if (b[i + 1] !== EMPTY) oppAdj++; }
      if (y > 0) { if (b[i - 5] === p) myAdj++; else if (b[i - 5] !== EMPTY) oppAdj++; }
      if (y < 4) { if (b[i + 5] === p) myAdj++; else if (b[i + 5] !== EMPTY) oppAdj++; }
      score += sign * (myAdj * 14 - oppAdj * 8);
      if (i !== CENTER) {
        // Penalize being half-sandwiched
        if (x > 0 && x < 4) {
          if (b[i - 1] === opponentOf(p) && b[i + 1] === EMPTY) score -= sign * 30;
          if (b[i + 1] === opponentOf(p) && b[i - 1] === EMPTY) score -= sign * 30;
        }
        if (y > 0 && y < 4) {
          if (b[i - 5] === opponentOf(p) && b[i + 5] === EMPTY) score -= sign * 30;
          if (b[i + 5] === opponentOf(p) && b[i - 5] === EMPTY) score -= sign * 30;
        }
      }
    }
    return score;
  }

  class SeegaAI {
    constructor() {
      this.nodes = 0;
      this.deadline = 0;
      this.aborted = false;
      this.repMap = new Map();
    }

    clearTT() {}

    negamax(pos, depth, alpha, beta, ply) {
      this.nodes++;
      if ((this.nodes & 1023) === 0 && this.deadline > 0 && Date.now() >= this.deadline) {
        this.aborted = true; return 0;
      }
      const w = getWinner(pos);
      if (w === 3) return 0;
      if (w !== 0) return w === pos.turn ? MATE - ply : -(MATE - ply);
      if (ply > 0 && this.repMap.size > 0 && (this.repMap.get(pos.hashHi + ',' + pos.hashLo) || 0) >= 2) {
        return -40;
      }
      if (depth <= 0 || ply >= 14) return evaluate(pos);

      const moves = getLegalMoves(pos);
      if (moves.length === 0) return evaluate(pos);

      // Order captures first in play phase
      if (pos.phase === PHASE_PLAY) {
        moves.sort((a, b) => {
          const ca = this.capScore(pos, a);
          const cb = this.capScore(pos, b);
          return cb - ca;
        });
      }

      let best = -INF;
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const res = makeMoveCopy(pos, m.from, m.to);
        const sameTurn = res.position.turn === pos.turn;
        const nextDepth = sameTurn ? depth : depth - 1;
        const sc = sameTurn
          ? this.negamax(res.position, nextDepth, alpha, beta, ply + 1)
          : -this.negamax(res.position, nextDepth, -beta, -alpha, ply + 1);
        if (this.aborted) return 0;
        if (sc > best) best = sc;
        if (sc > alpha) alpha = sc;
        if (alpha >= beta) break;
      }
      return best;
    }

    capScore(pos, m) {
      const b = pos.board;
      const mover = b[m.from];
      b[m.from] = EMPTY; b[m.to] = mover;
      const c = checkCapturesAt(b, m.to, mover, false).length;
      b[m.to] = EMPTY; b[m.from] = mover;
      return c * 100 + PST[m.to];
    }

    search(inputPos, options) {
      const opts = options || {};
      const timeLimitMs = opts.timeLimitMs !== undefined ? opts.timeLimitMs : 1500;
      const maxDepth = opts.maxDepth !== undefined ? opts.maxDepth : (inputPos.phase === PHASE_PLACE ? 3 : 8);
      const onProgress = opts.onProgress || null;
      const startTime = Date.now();
      this.nodes = 0; this.aborted = false;
      this.deadline = timeLimitMs > 0 ? startTime + timeLimitMs : 0;
      this.repMap.clear();
      if (opts.historyHashes) for (const h of opts.historyHashes) this.repMap.set(h, (this.repMap.get(h) || 0) + 1);

      const w = getWinner(inputPos);
      if (w !== 0) return { bestMove: null, score: w === inputPos.turn ? MATE : -MATE, depth: 0, nodes: 0, elapsedMs: 0, pv: [], topMoves: [], gameOver: w };

      const moves = getLegalMoves(inputPos);
      if (inputPos.phase === PHASE_PLACE) {
        // Fast smart placement heuristic: prefer center-adjacent squares that create capture setups
        const scored = moves.map(m => {
          const next = makeMoveCopy(inputPos, m.from, m.to).position;
          let sc = PST[m.to] * 3;
          const b = next.board;
          const x = m.to % SIZE, y = (m.to / SIZE) | 0;
          const me = inputPos.turn, opp = opponentOf(me);
          // Favor threatening enemy pieces or defending center
          if (x > 0 && b[m.to - 1] === opp) sc += 25;
          if (x < 4 && b[m.to + 1] === opp) sc += 25;
          if (y > 0 && b[m.to - 5] === opp) sc += 25;
          if (y < 4 && b[m.to + 5] === opp) sc += 25;
          // Big bonus for pairing across center!
          if ((m.to === 11 && b[13] === me) || (m.to === 13 && b[11] === me) || (m.to === 7 && b[17] === me) || (m.to === 17 && b[7] === me)) sc += 60;
          // Avoid dropping directly into opponent sandwich on turn 2
          if (x > 0 && x < 4 && b[m.to - 1] === opp && b[m.to + 1] === opp) sc -= 80;
          if (y > 0 && y < 4 && b[m.to - 5] === opp && b[m.to + 5] === opp) sc -= 80;
          return { mv: m, score: sc };
        }).sort((a, b) => b.score - a.score);
        const best = scored[0];
        return {
          bestMove: best.mv, score: best.score, depth: 1, nodes: moves.length,
          elapsedMs: Date.now() - startTime, nps: 0,
          pv: [{ from: best.mv.from, to: best.mv.to, alg: moveToAlg(best.mv) }],
          mateIn: 0, exactNote: '布子阶段：优先占中控盘与封锁夹击点',
          topMoves: scored.slice(0, 3).map(r => ({ from: r.mv.from, to: r.mv.to, place: r.mv.place, alg: moveToAlg(r.mv), score: r.score }))
        };
      }

      const rootMoves = moves.map(m => ({ mv: m, score: 0 }));
      let bestMove = rootMoves[0].mv, bestScore = 0, doneDepth = 0;

      for (let depth = 1; depth <= maxDepth; depth++) {
        let alpha = -INF, iterBest = rootMoves[0].mv, iterBestScore = -INF;
        const scores = new Array(rootMoves.length);
        for (let i = 0; i < rootMoves.length; i++) {
          const m = rootMoves[i].mv;
          const res = makeMoveCopy(inputPos, m.from, m.to);
          const sameTurn = res.position.turn === inputPos.turn;
          let sc = sameTurn
            ? this.negamax(res.position, depth, alpha, INF, 1)
            : -this.negamax(res.position, depth - 1, -INF, -alpha, 1);
          if (this.aborted) break;
          if (this.repMap.size > 0) {
            const cnt = this.repMap.get(res.position.hashHi + ',' + res.position.hashLo) || 0;
            if (cnt >= 1 && Math.abs(sc) < MATE - 100) sc -= cnt * 50;
          }
          scores[i] = sc;
          if (sc > iterBestScore) { iterBestScore = sc; iterBest = m; }
          if (sc > alpha) alpha = sc;
        }
        if (this.aborted) break;
        bestMove = iterBest; bestScore = iterBestScore; doneDepth = depth;
        for (let i = 0; i < rootMoves.length; i++) rootMoves[i].score = scores[i];
        rootMoves.sort((a, b) => b.score - a.score);

        const elapsedMs = Date.now() - startTime;
        if (onProgress) {
          onProgress({
            bestMove, score: bestScore, depth: doneDepth, nodes: this.nodes, elapsedMs,
            nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
            pv: [{ from: bestMove.from, to: bestMove.to, alg: moveToAlg(bestMove) }],
            mateIn: Math.abs(bestScore) > MATE - 100 ? Math.ceil((MATE - Math.abs(bestScore) + 1) / 2) : 0,
            topMoves: rootMoves.slice(0, 3).map(r => ({ from: r.mv.from, to: r.mv.to, remove: r.mv.remove, alg: moveToAlg(r.mv), score: r.score }))
          });
        }
        if (Math.abs(bestScore) > MATE - 100) break;
        if (timeLimitMs > 0 && elapsedMs > timeLimitMs * 0.65 && depth >= 4) break;
      }

      const elapsedMs = Date.now() - startTime;
      return {
        bestMove, score: bestScore, depth: doneDepth, nodes: this.nodes, elapsedMs,
        nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
        pv: [{ from: bestMove.from, to: bestMove.to, alg: moveToAlg(bestMove) }],
        mateIn: Math.abs(bestScore) > MATE - 100 ? Math.ceil((MATE - Math.abs(bestScore) + 1) / 2) : 0,
        topMoves: rootMoves.slice(0, 3).map(r => ({ from: r.mv.from, to: r.mv.to, remove: r.mv.remove, alg: moveToAlg(r.mv), score: r.score }))
      };
    }
  }

  return {
    SIZE, CELLS, CENTER, EMPTY, BLACK, WHITE,
    PHASE_PLACE, PHASE_PLAY, PHASE_REMOVE_BLOCKER, MATE,
    createInitialBoard, createPosition, clonePosition,
    positionToString, parsePositionString,
    getLegalMoves, isLegalMove, makeMoveCopy, getWinner,
    checkCapturesAt, opponentOf, idxToAlg, moveToAlg,
    SeegaAI
  };
});
