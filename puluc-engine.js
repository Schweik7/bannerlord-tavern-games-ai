(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PulucEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Exact rules from Bannerlord SandBox.BoardGames.BoardGamePuluc
  // 11 shared track tiles (0..10) + Home 1 (11) + Home 2 (12)
  // 6 pawns per side; P1 (BLACK) enters at -1 moving + toward 10; P2 (WHITE) enters at 11 moving - toward 0
  // Stick dice: 4 binary flips summed (0 -> 5): P(1)=4/16, P(2)=6/16, P(3)=4/16, P(4)=1/16, P(5)=1/16
  const TRACK = 11;
  const HOME_P1 = 11;
  const HOME_P2 = 12;
  const P1 = 1; // BLACK (starts first, moves 0 -> 10)
  const P2 = 2; // WHITE (moves 10 -> 0)

  const DICE_VALUES = [1, 2, 3, 4, 5];
  const DICE_PROBS = [0.25, 0.375, 0.25, 0.0625, 0.0625];

  function opponentOf(side) { return side === P1 ? P2 : P1; }

  // Each pawn: { id, owner, x (-1 spawn P1 / 11 spawn P2 / 0..10 track), inSpawn, isTop, captured, capturedBy, dir (0=fwd, 1=back), below: [ids] }
  function createPosition(pawns, turn, dice) {
    if (!pawns) {
      pawns = [];
      for (let i = 0; i < 6; i++) {
        pawns.push({ id: i, owner: P1, x: -1, inSpawn: true, isTop: true, captured: false, alive: true, dir: 0, below: [] });
      }
      for (let i = 0; i < 6; i++) {
        pawns.push({ id: 6 + i, owner: P2, x: 11, inSpawn: true, isTop: true, captured: false, alive: true, dir: 0, below: [] });
      }
    }
    return {
      pawns,
      turn: turn || P1,
      dice: dice !== undefined ? dice : -1
    };
  }

  function clonePosition(pos) {
    return {
      turn: pos.turn,
      dice: pos.dice,
      pawns: pos.pawns.map(p => ({
        id: p.id, owner: p.owner, x: p.x, inSpawn: p.inSpawn,
        isTop: p.isTop, captured: p.captured, alive: p.alive,
        dir: p.dir, below: p.below.slice()
      }))
    };
  }

  function positionToString(pos) {
    return JSON.stringify(pos);
  }

  function parsePositionString(str) {
    try { return JSON.parse(str); } catch (_) { return null; }
  }

  function rollStickDice() {
    const s = ((Math.random() < 0.5) ? 1 : 0) + ((Math.random() < 0.5) ? 1 : 0) + ((Math.random() < 0.5) ? 1 : 0) + ((Math.random() < 0.5) ? 1 : 0);
    return s === 0 ? 5 : s;
  }

  function countAlive(pos, side) {
    let c = 0;
    for (const p of pos.pawns) if (p.owner === side && p.alive) c++;
    return c;
  }

  function getWinner(pos) {
    if (countAlive(pos, P1) === 0) return P2;
    if (countAlive(pos, P2) === 0) return P1;
    return 0;
  }

  function computeDestination(pawn, dice) {
    const startX = (pawn.inSpawn && pawn.owner === P2) ? 11 : pawn.x;
    const isBack = pawn.dir === 1;
    // Per BoardGamePuluc.cs: (PlayerOne ^ flag) ? num + dice : num - dice
    let dest = ((pawn.owner === P1) !== isBack) ? (startX + dice) : (startX - dice);
    let newDir = pawn.dir;
    if (dest < 0) {
      if (isBack) { dest = HOME_P1; }
      else { dest = -dest; newDir = 1; }
    } else if (dest > 10) {
      if (isBack) { dest = HOME_P2; }
      else { dest = 20 - dest; newDir = 1; }
    }
    return { dest, newDir };
  }

  function getTopPawnAt(pos, tile) {
    for (const p of pos.pawns) {
      if (p.alive && p.isTop && !p.inSpawn && p.x === tile) return p;
    }
    return null;
  }

  function getLegalMoves(pos, side, diceOverride) {
    const s = side || pos.turn;
    const dice = diceOverride !== undefined ? diceOverride : pos.dice;
    if (dice <= 0) return [];
    const moves = [];
    const seenSpawn = { fwd: false };
    for (const p of pos.pawns) {
      if (!p.alive || p.owner !== s || !p.isTop) continue;
      // Deduplicate identical pawns waiting in spawn
      if (p.inSpawn) {
        if (seenSpawn.fwd) continue;
        seenSpawn.fwd = true;
      }
      const { dest, newDir } = computeDestination(p, dice);
      if (dest === HOME_P1 || dest === HOME_P2) {
        moves.push({ pawnId: p.id, from: p.inSpawn ? -1 : p.x, to: dest, newDir, isCapture: false, isHome: true });
      } else {
        const occ = getTopPawnAt(pos, dest);
        if (!occ || occ.owner !== s || occ.id === p.id) {
          const isCap = !!(occ && occ.owner !== s);
          moves.push({
            pawnId: p.id,
            from: p.inSpawn ? -1 : p.x,
            to: dest,
            newDir,
            isCapture: isCap,
            captureCount: isCap ? 1 + occ.below.length : 0,
            isHome: false
          });
        }
      }
    }
    return moves;
  }

  function makeMoveCopy(pos, move) {
    const next = clonePosition(pos);
    const p = next.pawns[move.pawnId];
    const dest = move.to;
    let capturedIds = [];
    let eliminatedIds = [];

    if (dest === HOME_P1 || dest === HOME_P2) {
      // Return friendly pawns to spawn, permanently eliminate enemy prisoners!
      for (const bid of p.below) {
        const bp = next.pawns[bid];
        if (bp.owner === p.owner) {
          bp.inSpawn = true; bp.isTop = true; bp.captured = false; bp.dir = 0; bp.below = [];
          bp.x = bp.owner === P1 ? -1 : 11;
        } else {
          bp.alive = false; bp.isTop = false; bp.captured = true; bp.x = -2; bp.below = [];
          eliminatedIds.push(bp.id);
        }
      }
      p.inSpawn = true; p.isTop = true; p.captured = false; p.dir = 0; p.below = [];
      p.x = p.owner === P1 ? -1 : 11;
    } else {
      const occ = getTopPawnAt(next, dest);
      p.inSpawn = false;
      p.x = dest;
      p.dir = move.newDir;
      for (const bid of p.below) next.pawns[bid].x = dest;
      if (occ && occ.owner !== p.owner) {
        p.dir = 1;
        const capStack = [occ.id, ...occ.below];
        capturedIds = capStack;
        for (const cid of capStack) {
          const cp = next.pawns[cid];
          cp.isTop = false; cp.captured = true; cp.x = dest;
        }
        occ.below = [];
        p.below.push(...capStack);
      }
    }

    next.turn = opponentOf(next.turn);
    next.dice = -1;
    return { position: next, capturedIds, eliminatedIds, winner: getWinner(next) };
  }

  function moveToAlg(m) {
    const f = m.from === -1 ? '基地' : `${m.from + 1}号`;
    const t = (m.to === HOME_P1 || m.to === HOME_P2) ? '回营' : `${m.to + 1}号`;
    const tag = m.isCapture ? ` (俘虏${m.captureCount})` : m.isHome ? ' (送回)' : '';
    return `${f} → ${t}${tag}`;
  }

  // Rich evaluation from `perspective` side
  function evaluate(pos, perspective) {
    const opp = opponentOf(perspective);
    const myAlive = countAlive(pos, perspective);
    const oppAlive = countAlive(pos, opp);
    if (oppAlive === 0) return 10000;
    if (myAlive === 0) return -10000;

    let sc = (myAlive - oppAlive) * 200;

    for (const p of pos.pawns) {
      if (!p.alive) continue;
      const sign = p.owner === perspective ? 1 : -1;
      if (p.captured) {
        sc += sign * (-30);
        continue;
      }
      if (p.inSpawn) {
        sc += sign * 5;
        continue;
      }
      // Track position progress
      const distHome = p.owner === P1 ? p.x + 1 : 11 - p.x;
      const enemyPrisoners = p.below.reduce((acc, bid) => acc + (pos.pawns[bid].owner !== p.owner ? 1 : 0), 0);

      if (p.dir === 1 && enemyPrisoners > 0) {
        // Big bonus for carrying enemy prisoners close to home!
        sc += sign * (enemyPrisoners * 65 + (12 - distHome) * enemyPrisoners * 8);
      } else if (p.dir === 0) {
        // Advancing pawns ready to ambush get mild value
        sc += sign * (12 + Math.min(distHome, 6) * 2);
      } else {
        // Empty returning pawn gets minor value
        sc += sign * 8;
      }

      // Check immediate capture vulnerability: is there an enemy top pawn within 1..4 behind/ahead?
      for (const e of pos.pawns) {
        if (!e.alive || e.owner === p.owner || !e.isTop) continue;
        for (let di = 0; di < DICE_VALUES.length; di++) {
          const { dest } = computeDestination(e, DICE_VALUES[di]);
          if (dest === p.x) {
            const risk = (1 + enemyPrisoners * 2.2) * DICE_PROBS[di] * 85;
            sc -= sign * risk;
          }
        }
      }
    }
    return sc;
  }

  class PulucAI {
    constructor() {
      this.nodes = 0;
    }
    clearTT() {}

    expectiMax(pos, depth, perspective, isChance) {
      this.nodes++;
      const w = getWinner(pos);
      if (w !== 0) return w === perspective ? 10000 : -10000;
      if (depth <= 0) return evaluate(pos, perspective);

      if (isChance) {
        let ev = 0;
        for (let i = 0; i < DICE_VALUES.length; i++) {
          const d = DICE_VALUES[i];
          const pPos = clonePosition(pos);
          pPos.dice = d;
          ev += DICE_PROBS[i] * this.expectiMax(pPos, depth - 1, perspective, false);
        }
        return ev;
      }

      const moves = getLegalMoves(pos, pos.turn, pos.dice);
      if (moves.length === 0) {
        const skip = clonePosition(pos);
        skip.turn = opponentOf(skip.turn);
        skip.dice = -1;
        return this.expectiMax(skip, depth - 1, perspective, true);
      }

      const isMax = pos.turn === perspective;
      let best = isMax ? -Infinity : Infinity;
      for (const m of moves) {
        const nxt = makeMoveCopy(pos, m).position;
        const val = this.expectiMax(nxt, depth - 1, perspective, true);
        if (isMax ? val > best : val < best) best = val;
      }
      return best;
    }

    search(inputPos, options) {
      const opts = options || {};
      const startTime = Date.now();
      this.nodes = 0;
      const w = getWinner(inputPos);
      if (w !== 0) return { bestMove: null, score: w === inputPos.turn ? 10000 : -10000, depth: 0, nodes: 0, elapsedMs: 0, pv: [], topMoves: [], gameOver: w };

      if (inputPos.dice <= 0) {
        return {
          bestMove: null, score: 0, depth: 0, nodes: 0, elapsedMs: 0, pv: [], topMoves: [],
          exactNote: '请先选择/投掷本回合点数（1~5）'
        };
      }

      const moves = getLegalMoves(inputPos, inputPos.turn, inputPos.dice);
      if (moves.length === 0) {
        return {
          bestMove: null, score: 0, depth: 0, nodes: 0, elapsedMs: 0, pv: [], topMoves: [],
          exactNote: '当前点数无合法走法，需跳过回合'
        };
      }

      // Depth 3 = my move -> chance(5) -> opp move -> chance -> eval (exact expected value!)
      // Use depth 3 for fast <= 80ms, depth 4 if user picks higher thinkMs
      const depth = (opts.timeLimitMs || 2000) >= 3500 ? 4 : 3;
      const perspective = inputPos.turn;

      const scored = moves.map(m => {
        const nxt = makeMoveCopy(inputPos, m).position;
        const val = this.expectiMax(nxt, depth - 1, perspective, true);
        return { mv: m, score: val };
      }).sort((a, b) => b.score - a.score);

      const best = scored[0];
      const elapsedMs = Date.now() - startTime;
      return {
        bestMove: best.mv,
        score: Math.round(best.score),
        depth,
        nodes: this.nodes,
        elapsedMs,
        nps: elapsedMs > 0 ? Math.round((this.nodes * 1000) / elapsedMs) : this.nodes,
        pv: [{ from: best.mv.from, to: best.mv.to, alg: moveToAlg(best.mv) }],
        mateIn: 0,
        exactNote: `精确期望值 (点数=${inputPos.dice}, EV=${best.score.toFixed(1)})`,
        topMoves: scored.slice(0, 3).map(r => ({
          pawnId: r.mv.pawnId, from: r.mv.from, to: r.mv.to, newDir: r.mv.newDir,
          isCapture: r.mv.isCapture, captureCount: r.mv.captureCount, isHome: r.mv.isHome,
          alg: moveToAlg(r.mv), score: Math.round(r.score)
        }))
      };
    }
  }

  return {
    TRACK, HOME_P1, HOME_P2, P1, P2, DICE_VALUES, DICE_PROBS,
    opponentOf, createPosition, clonePosition, positionToString, parsePositionString,
    rollStickDice, countAlive, getWinner, computeDestination, getTopPawnAt,
    getLegalMoves, makeMoveCopy, evaluate, moveToAlg,
    PulucAI
  };
});
