(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MuTorereEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Exact rules from Bannerlord SandBox.BoardGames.BoardGameMuTorere
  // Tiles: 0 = center (putahi), 1..8 = outer ring clockwise
  // Neighbors of outer tile i (1..8): left = i===1 ? 8 : i-1, right = i===8 ? 1 : i+1
  const EMPTY = 0;
  const BLACK = 1; // Player who starts first (tiles 1,2,3,4)
  const WHITE = 2; // Second player (tiles 5,6,7,8)

  const LEFT = [0, 8, 1, 2, 3, 4, 5, 6, 7];
  const RIGHT = [0, 2, 3, 4, 5, 6, 7, 8, 1];

  // Retrograde tablebase results (from perspective of side to move)
  const RES_DRAW = 0;
  const RES_WIN = 1;
  const RES_LOSS = -1;

  function createInitialBoard() {
    // [center=0, 1..4=BLACK, 5..8=WHITE] per BoardGameMuTorere.PreplaceUnits
    return new Uint8Array([EMPTY, BLACK, BLACK, BLACK, BLACK, WHITE, WHITE, WHITE, WHITE]);
  }

  function opponentOf(side) {
    return side === BLACK ? WHITE : BLACK;
  }

  function createPosition(board, turn) {
    return {
      board: board ? new Uint8Array(board) : createInitialBoard(),
      turn: turn || BLACK
    };
  }

  function clonePosition(pos) {
    return { board: new Uint8Array(pos.board), turn: pos.turn };
  }

  function positionToString(pos) {
    let s = pos.turn === BLACK ? 'B:' : 'W:';
    for (let i = 0; i < 9; i++) s += pos.board[i];
    return s;
  }

  function parsePositionString(str) {
    const parts = str.trim().split(':');
    if (parts.length !== 2 || parts[1].length !== 9) return null;
    const turn = parts[0].toUpperCase() === 'W' ? WHITE : BLACK;
    const b = new Uint8Array(9);
    for (let i = 0; i < 9; i++) {
      const v = parts[1].charCodeAt(i) - 48;
      if (v < 0 || v > 2) return null;
      b[i] = v;
    }
    return createPosition(b, turn);
  }

  function findEmptyTile(board) {
    for (let i = 0; i < 9; i++) {
      if (board[i] === EMPTY) return i;
    }
    return -1;
  }

  function getLegalMoves(pos, side) {
    const s = side || pos.turn;
    const b = pos.board;
    const e = findEmptyTile(b);
    if (e === -1) return [];
    const moves = [];
    if (e === 0) {
      // Any outer piece of side `s` with at least one enemy ring neighbor can move to center 0
      for (let i = 1; i <= 8; i++) {
        if (b[i] === s && (b[LEFT[i]] !== s || b[RIGHT[i]] !== s)) {
          moves.push({ from: i, to: 0 });
        }
      }
    } else {
      // Piece on center 0 can always move to empty outer tile e
      if (b[0] === s) moves.push({ from: 0, to: e });
      // Ring-adjacent pieces of side `s` can slide into e
      if (b[LEFT[e]] === s) moves.push({ from: LEFT[e], to: e });
      if (b[RIGHT[e]] === s) moves.push({ from: RIGHT[e], to: e });
    }
    return moves;
  }

  function isLegalMove(pos, from, to) {
    return getLegalMoves(pos).some(m => m.from === from && m.to === to);
  }

  function makeMoveCopy(pos, from, to) {
    const next = clonePosition(pos);
    next.board[to] = next.board[from];
    next.board[from] = EMPTY;
    next.turn = opponentOf(next.turn);
    return { position: next, winner: getWinner(next) };
  }

  function getWinner(pos) {
    if (getLegalMoves(pos, pos.turn).length === 0) return opponentOf(pos.turn);
    return 0;
  }

  function tileLabel(idx) {
    return idx === 0 ? '中枢(0)' : `外${idx}`;
  }

  function moveToAlg(from, to) {
    return `${from === 0 ? '0' : from} → ${to === 0 ? '0' : to}`;
  }

  // =========================================================
  // Exact Retrograde Tablebase Solver (solves ALL reachable states!)
  // =========================================================
  let _tablebase = null;

  function stateKey(board, turn) {
    // Base-3 encoding (3^9 = 19683) * 2 = 39366 states
    let code = 0;
    for (let i = 0; i < 9; i++) {
      code = code * 3 + board[i];
    }
    return (code << 1) | (turn === WHITE ? 1 : 0);
  }

  function buildTablebase() {
    if (_tablebase) return _tablebase;

    // BFS all reachable states from initial position
    const init = createPosition();
    const visited = new Map();
    const states = [];
    const queue = [init];
    const k0 = stateKey(init.board, init.turn);
    visited.set(k0, 0);
    states.push(init);

    const children = [];
    const parents = [];
    parents.push([]);

    let head = 0;
    while (head < states.length) {
      const st = states[head];
      const moves = getLegalMoves(st);
      const ch = [];
      for (const m of moves) {
        const nxt = clonePosition(st);
        nxt.board[m.to] = nxt.board[m.from];
        nxt.board[m.from] = EMPTY;
        nxt.turn = opponentOf(nxt.turn);
        const nk = stateKey(nxt.board, nxt.turn);
        let cid = visited.get(nk);
        if (cid === undefined) {
          cid = states.length;
          visited.set(nk, cid);
          states.push(nxt);
          parents.push([]);
        }
        ch.push({ cid, move: m });
        parents[cid].push(head);
      }
      children.push(ch);
      head++;
    }

    const n = states.length;
    const outcome = new Int8Array(n); // 0=draw/unknown, 1=win, -1=loss
    const dtm = new Int16Array(n);    // distance to mate (plies)
    const remaining = new Int16Array(n);
    const q = [];

    for (let i = 0; i < n; i++) {
      remaining[i] = children[i].length;
      if (children[i].length === 0) {
        outcome[i] = RES_LOSS;
        dtm[i] = 0;
        q.push(i);
      }
    }

    // Retrograde propagation
    let qh = 0;
    while (qh < q.length) {
      const cid = q[qh++];
      const co = outcome[cid];
      const cd = dtm[cid];
      const ps = parents[cid];
      for (let i = 0; i < ps.length; i++) {
        const pid = ps[i];
        if (outcome[pid] !== 0) continue;
        if (co === RES_LOSS) {
          // Parent can move to a losing child -> parent is WIN!
          outcome[pid] = RES_WIN;
          dtm[pid] = cd + 1;
          q.push(pid);
        } else if (co === RES_WIN) {
          remaining[pid]--;
          if (remaining[pid] === 0) {
            // All children are winning for opponent -> parent is LOSS!
            outcome[pid] = RES_LOSS;
            dtm[pid] = cd + 1;
            q.push(pid);
          }
        }
      }
    }

    _tablebase = { visited, states, children, outcome, dtm, count: n };
    return _tablebase;
  }

  class MuTorereAI {
    constructor() {
      this.tb = buildTablebase();
    }

    search(pos, options) {
      const opts = options || {};
      const startTime = Date.now();
      const historyKeys = new Set(opts.historyHashes || []);
      const tb = this.tb;
      const w = getWinner(pos);
      if (w !== 0) {
        return { bestMove: null, score: -10000, depth: 0, nodes: 1, elapsedMs: 0, pv: [], topMoves: [], gameOver: w };
      }

      const key = stateKey(pos.board, pos.turn);
      let id = tb.visited.get(key);
      const moves = getLegalMoves(pos);

      // If arbitrary edited state not in reachable BFS, compute via exact lookup fallback
      const evalMove = (m) => {
        const next = makeMoveCopy(pos, m.from, m.to).position;
        const nk = stateKey(next.board, next.turn);
        const nid = tb.visited.get(nk);
        const isRep = historyKeys.has(positionToString(next));
        if (nid === undefined) {
          // Fallback: check immediate trap / mobility
          const oppMoves = getLegalMoves(next).length;
          return {
            mv: m,
            outcome: oppMoves === 0 ? RES_WIN : RES_DRAW,
            dtm: oppMoves === 0 ? 1 : 0,
            score: oppMoves === 0 ? 10000 : -oppMoves * 10 - (isRep ? 5 : 0)
          };
        }
        const co = tb.outcome[nid];
        const cd = tb.dtm[nid];
        // Child is opponent's turn: child LOSS = our WIN
        let myOut = co === RES_LOSS ? RES_WIN : co === RES_WIN ? RES_LOSS : RES_DRAW;
        let sc = 0;
        if (myOut === RES_WIN) sc = 10000 - cd * 10;
        else if (myOut === RES_LOSS) sc = -10000 + cd * 10;
        else sc = isRep ? -20 : 0;
        return { mv: m, outcome: myOut, dtm: cd + 1, score: sc };
      };

      const ranked = moves.map(evalMove);
      ranked.sort((a, b) => b.score - a.score);

      const best = ranked[0];
      // Extract PV
      const pv = [{ from: best.mv.from, to: best.mv.to, alg: moveToAlg(best.mv.from, best.mv.to) }];
      let cur = makeMoveCopy(pos, best.mv.from, best.mv.to).position;
      const pvSeen = new Set([positionToString(pos)]);
      for (let i = 0; i < 10; i++) {
        const ck = positionToString(cur);
        if (pvSeen.has(ck) || getWinner(cur) !== 0) break;
        pvSeen.add(ck);
        const cm = getLegalMoves(cur).map(m => {
          const nxt = makeMoveCopy(cur, m.from, m.to).position;
          const nid = tb.visited.get(stateKey(nxt.board, nxt.turn));
          const co = nid !== undefined ? tb.outcome[nid] : 0;
          const cd = nid !== undefined ? tb.dtm[nid] : 0;
          const sc = co === RES_LOSS ? 10000 - cd * 10 : co === RES_WIN ? -10000 + cd * 10 : 0;
          return { mv: m, sc };
        }).sort((a, b) => b.sc - a.sc)[0];
        if (!cm) break;
        pv.push({ from: cm.mv.from, to: cm.mv.to, alg: moveToAlg(cm.mv.from, cm.mv.to) });
        cur = makeMoveCopy(cur, cm.mv.from, cm.mv.to).position;
      }

      const elapsedMs = Date.now() - startTime;
      const mateIn = best.outcome === RES_WIN ? Math.ceil(best.dtm / 2) : best.outcome === RES_LOSS ? Math.ceil(best.dtm / 2) : 0;
      const note = best.outcome === RES_WIN ? `必胜库解 (${best.dtm}步)` : best.outcome === RES_LOSS ? `必败 (${best.dtm}步)` : '理论和棋（等待对手失误）';

      return {
        bestMove: best.mv,
        score: best.score,
        depth: 'TB',
        nodes: tb.count,
        elapsedMs,
        nps: 0,
        pv,
        mateIn,
        exactNote: note,
        topMoves: ranked.slice(0, 3).map(r => ({
          from: r.mv.from,
          to: r.mv.to,
          alg: moveToAlg(r.mv.from, r.mv.to),
          score: r.score,
          label: r.outcome === RES_WIN ? `胜${r.dtm}步` : r.outcome === RES_LOSS ? `负${r.dtm}步` : '和棋'
        }))
      };
    }
  }

  return {
    EMPTY,
    BLACK,
    WHITE,
    LEFT,
    RIGHT,
    createInitialBoard,
    createPosition,
    clonePosition,
    positionToString,
    parsePositionString,
    getLegalMoves,
    isLegalMove,
    makeMoveCopy,
    getWinner,
    opponentOf,
    tileLabel,
    moveToAlg,
    buildTablebase,
    MuTorereAI
  };
});
