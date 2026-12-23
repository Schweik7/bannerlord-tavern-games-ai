const assert = require('assert');
const MT = require('./mu-torere-engine.js');
const KN = require('./konane-engine.js');
const BC = require('./baghchal-engine.js');
const SG = require('./seega-engine.js');
const PL = require('./puluc-engine.js');

console.log('=== 1. MuTorere (Vlandia) ===');
{
  const tb = MT.buildTablebase();
  console.log(`  Tablebase built: ${tb.count} reachable states`);
  const init = MT.createPosition();
  assert.strictEqual(init.board[0], 0, 'Center empty');
  assert.strictEqual(init.board[1], 1, 'P1 on 1..4');
  assert.strictEqual(init.board[5], 2, 'P2 on 5..8');
  // P1 can only move 1 or 4 to center 0 (2 and 3 have only friendly neighbors!)
  const m0 = MT.getLegalMoves(init).map(m => m.from).sort((a, b) => a - b);
  assert.deepStrictEqual(m0, [1, 4], 'Only 1 and 4 flanked by enemy can move to center');
  const ai = new MT.MuTorereAI();
  const r = ai.search(init);
  console.log(`  Opening: best=${MT.moveToAlg(r.bestMove.from, r.bestMove.to)}, note=${r.exactNote}, time=${r.elapsedMs}ms`);
  // Play 10 games vs random opponent: tablebase AI must NEVER lose!
  let wins = 0, draws = 0, losses = 0;
  for (let g = 0; g < 10; g++) {
    let pos = MT.createPosition();
    const mySide = (g % 2 === 0) ? MT.BLACK : MT.WHITE;
    let w = 0, steps = 0;
    while (steps < 80) {
      w = MT.getWinner(pos);
      if (w) break;
      const mv = pos.turn === mySide ? ai.search(pos).bestMove : (() => {
        const ms = MT.getLegalMoves(pos);
        return ms[(Math.random() * ms.length) | 0];
      })();
      pos = MT.makeMoveCopy(pos, mv.from, mv.to).position;
      steps++;
    }
    if (w === mySide) wins++; else if (w === 0) draws++; else losses++;
  }
  assert.strictEqual(losses, 0, 'MuTorere exact TB AI must never lose');
  console.log(`  vs Random (10 games): W=${wins} D=${draws} L=${losses}`);
}

console.log('\n=== 2. Konane (Sturgia) ===');
{
  const init = KN.createPosition();
  assert.strictEqual(init.blackCount, 18);
  assert.strictEqual(init.whiteCount, 18);
  const r1 = KN.getLegalMoves(init);
  assert.strictEqual(r1.length, 4, '4 Black opening removals (0,0),(5,5),(2,2),(3,3)');
  const after1 = KN.makeMoveCopy(init, 2 * 6 + 2, 2 * 6 + 2).position; // remove (2,2)
  const r2 = KN.getLegalMoves(after1).map(m => KN.idxToAlg(m.remove)).sort();
  assert.deepStrictEqual(r2, ['C4', 'D3'], 'Second removal must be (2,3) or (3,2)');
  let pos = KN.makeMoveCopy(after1, 3 * 6 + 2, 3 * 6 + 2).position; // remove (2,3) -> (3,2) is C4/D3
  assert.strictEqual(pos.phase, KN.PHASE_PLAY);

  // Hash & undo check
  const ai = new KN.KonaneAI();
  const snapB = new Uint8Array(pos.board), sHi = pos.hashHi, sLo = pos.hashLo;
  const mv0 = KN.getLegalMoves(pos)[0];
  const mvEnc = mv0.from | (mv0.to << 6);
  const tok = ai.doMove(pos, mvEnc);
  const fresh = KN.createPosition(pos.board, pos.turn, pos.phase, pos.firstRemoved);
  assert.strictEqual(pos.hashHi, fresh.hashHi, 'Konane hashHi matches');
  assert.strictEqual(pos.hashLo, fresh.hashLo, 'Konane hashLo matches');
  ai.undoMove(pos, mvEnc, tok);
  assert.deepStrictEqual(pos.board, snapB, 'Konane board restored');
  assert.strictEqual(pos.hashHi, sHi);
  assert.strictEqual(pos.hashLo, sLo);

  const res = ai.search(pos, { timeLimitMs: 800 });
  console.log(`  Opening jump search: depth=${res.depth}, nodes=${res.nodes}, best=${KN.moveToAlg(res.bestMove)}, score=${res.score}`);

  // Play 6 games vs random
  let wins = 0;
  for (let g = 0; g < 6; g++) {
    let p = KN.createPosition();
    const mySide = g % 2 === 0 ? KN.BLACK : KN.WHITE;
    let w = 0;
    while (!w) {
      w = KN.getWinner(p);
      if (w) break;
      let mv;
      if (p.turn === mySide) mv = ai.search(p, { timeLimitMs: 120 }).bestMove;
      else {
        const ms = KN.getLegalMoves(p);
        mv = ms[(Math.random() * ms.length) | 0];
      }
      p = KN.makeMoveCopy(p, mv.from, mv.to).position;
    }
    if (w === mySide) wins++;
  }
  console.log(`  vs Random (6 games): W=${wins}/6`);
}

console.log('\n=== 3. BaghChal (Battania) ===');
{
  const init = BC.createPosition();
  assert.strictEqual(BC.getLegalMoves(init).length, 21, '21 empty cells for first goat');
  // Verify diagonal rules: (1,0) has NO diagonals, (0,0) has diagonal (1,1)
  assert.strictEqual(BC.SLIDE_ADJ[1].includes(0 + 5), false, '(1,0) cannot move diagonally to (0,1)');
  assert.strictEqual(BC.SLIDE_ADJ[0].includes(1 + 5), true, '(0,0) can move diagonally to (1,1)');

  // Test tiger capture
  const b = new Uint8Array(BC.CELLS);
  b[0] = BC.TIGER; b[6] = BC.GOAT; // (1,1) goat jumpable to (2,2)=12
  const pT = BC.createPosition(b, BC.TIGER, 19, 0);
  const resCap = BC.makeMoveCopy(pT, 0, 12);
  assert.strictEqual(resCap.captured.length, 1, 'Tiger jumps diagonally and captures goat');
  assert.strictEqual(resCap.position.goatsCaptured, 1);

  // Hash & undo check
  const ai = new BC.BaghChalAI();
  const sB = new Uint8Array(pT.board), sHi = pT.hashHi, sLo = pT.hashLo, sG = pT.goatsCaptured;
  const mv = ai.encodeMove(0, 12);
  const tok = ai.doMove(pT, mv);
  const fresh = BC.createPosition(pT.board, pT.turn, pT.goatsInHand, pT.goatsCaptured);
  assert.strictEqual(pT.hashHi, fresh.hashHi, 'BaghChal hashHi matches');
  assert.strictEqual(pT.hashLo, fresh.hashLo, 'BaghChal hashLo matches');
  ai.undoMove(pT, mv, tok);
  assert.deepStrictEqual(pT.board, sB);
  assert.strictEqual(pT.hashHi, sHi);
  assert.strictEqual(pT.goatsCaptured, sG);

  const sr = ai.search(init, { timeLimitMs: 800 });
  console.log(`  Opening goat search: depth=${sr.depth}, nodes=${sr.nodes}, best=${BC.moveToAlg(sr.bestMove)}, score=${sr.score}`);
}

console.log('\n=== 4. Seega (Aserai) ===');
{
  const init = SG.createPosition();
  assert.strictEqual(init.board[10], SG.BLACK);
  assert.strictEqual(init.board[14], SG.BLACK);
  assert.strictEqual(init.board[2], SG.WHITE);
  assert.strictEqual(init.board[22], SG.WHITE);
  assert.strictEqual(init.board[12], SG.EMPTY);
  assert.strictEqual(SG.getLegalMoves(init).length, 20, '20 legal placement cells (25 - 4 - center)');

  // Test center immunity to capture
  const b = new Uint8Array(SG.CELLS);
  b[12] = SG.WHITE; // on center!
  b[11] = SG.BLACK;
  b[14] = SG.BLACK;
  b[0] = SG.WHITE;
  const p = SG.createPosition(b, SG.BLACK, SG.PHASE_PLAY, 0, 0, 0);
  const r = SG.makeMoveCopy(p, 14, 13);
  assert.strictEqual(r.captured.length, 0, 'Piece on center (2,2) is immune to capture!');

  // Test normal capture + barrier win check
  const b2 = new Uint8Array(SG.CELLS);
  b2[7] = SG.WHITE; b2[6] = SG.BLACK; b2[13] = SG.BLACK; b2[20] = SG.WHITE;
  const p2 = SG.createPosition(b2, SG.BLACK, SG.PHASE_PLAY, 0, 0, 0);
  const r2 = SG.makeMoveCopy(p2, 13, 8);
  assert.strictEqual(r2.captured.length, 1, 'Normal sandwich capture works');

  const ai = new SG.SeegaAI();
  const sPlace = ai.search(init, { timeLimitMs: 300 });
  console.log(`  Placement: best=${SG.moveToAlg(sPlace.bestMove)}, score=${sPlace.score}`);
  const sPlay = ai.search(p2, { timeLimitMs: 500 });
  console.log(`  Play search: depth=${sPlay.depth}, nodes=${sPlay.nodes}, best=${SG.moveToAlg(sPlay.bestMove)}, score=${sPlay.score}`);
}

console.log('\n=== 5. Puluc (Khuzait) ===');
{
  const sumP = PL.DICE_PROBS.reduce((a, b) => a + b, 0);
  assert(Math.abs(sumP - 1.0) < 1e-9, 'Dice probabilities sum to 1');

  const init = PL.createPosition();
  init.dice = 2;
  const mvs = PL.getLegalMoves(init);
  assert.strictEqual(mvs.length, 1, 'Deduplicated spawn pawn moves to tile 1 (idx 1)');
  assert.strictEqual(mvs[0].to, 1);

  // Test capture + permanent elimination when carried home
  const p1 = PL.makeMoveCopy(init, mvs[0]).position; // P1 pawn at x=1
  p1.dice = 10; // test direct capture with P2
  const p2moves = PL.getLegalMoves(p1, PL.P2, 10); // 11 - 10 = 1 -> captures P1!
  assert.strictEqual(p2moves[0].isCapture, true, 'P2 captures P1 on tile 1');
  const afterCap = PL.makeMoveCopy(p1, p2moves[0]).position;
  assert.strictEqual(afterCap.pawns[6].dir, 1, 'Capturing pawn reverses direction');
  assert.strictEqual(afterCap.pawns[0].captured, true, 'Victim is captured');
  // P2 rolls 1 -> moves from 1 + 1 = 2 (wait dir=1 for P2 means +1 toward 11!)
  const destInfo = PL.computeDestination(afterCap.pawns[6], 10);
  assert.strictEqual(destInfo.dest, PL.HOME_P2, 'P2 carrying prisoner reaches homebase 12');
  const afterHome = PL.makeMoveCopy(afterCap, { pawnId: 6, from: 1, to: PL.HOME_P2, newDir: 1 });
  assert.strictEqual(afterHome.eliminatedIds.length, 1, 'Captured enemy permanently eliminated!');
  assert.strictEqual(PL.countAlive(afterHome.position, PL.P1), 5);
  assert.strictEqual(PL.countAlive(afterHome.position, PL.P2), 6);

  const ai = new PL.PulucAI();
  init.dice = 3;
  const sr = ai.search(init, { timeLimitMs: 1500 });
  console.log(`  Puluc ExpectiMax: depth=${sr.depth}, nodes=${sr.nodes}, best=${PL.moveToAlg(sr.bestMove)}, note=${sr.exactNote}, time=${sr.elapsedMs}ms`);
}

console.log('\nALL 5 NEW ENGINES PASSED EVERY RULE & SEARCH TEST!');
