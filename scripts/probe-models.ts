import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseCards } from '../src/engine/cards';
import { computeAbstractActions, encodeFeatures } from '../src/engine/features';
import { applyAction, createHand, DEFAULT_CASH_CONFIG } from '../src/engine/game';
import { evalModel, loadModelFromBuffer } from '../src/engine/nn';
import type { HandState } from '../src/engine/types';

function makeFixedState(opts: {
  depthBB: number;
  hero: string;
  villain: string;
  board: string;
  buttonSeat: 0 | 1;
  actions: Array<{ type: 'check' | 'call' | 'bet' | 'raise' | 'all_in'; amount?: number }>;
}): HandState {
  const heroCards = parseCards(opts.hero);
  const vilCards = parseCards(opts.villain);
  const boardCards = parseCards(opts.board);
  const used = new Set([...heroCards, ...vilCards, ...boardCards]);
  const dummy: number[] = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) dummy.push(c);

  const dealOrder = [heroCards[0], heroCards[1], vilCards[0], vilCards[1]];
  const pad = (i: number) => boardCards[i] ?? dummy.pop()!;
  dealOrder.push(dummy.pop()!, pad(0), pad(1), pad(2));
  dealOrder.push(dummy.pop()!, pad(3));
  dealOrder.push(dummy.pop()!, pad(4));
  const fixedDeck = [...dummy, ...dealOrder.reverse()];

  const stack = opts.depthBB * 2;
  let state = createHand({
    handNumber: 1,
    config: { ...DEFAULT_CASH_CONFIG, startingStack: stack, autoTopUp: false },
    buttonSeat: opts.buttonSeat,
    stacks: [stack, stack],
    names: ['Hero', 'Villain'],
    fixedDeck,
  });
  for (const a of opts.actions) {
    state = applyAction(state, a);
  }
  return state;
}

function probeModel(tag: '25bb' | '50bb' | '100bb' | '200bb', depthBB: number) {
  const path = resolve(process.cwd(), `public/models/holdem_${tag}.bin`);
  const buf = readFileSync(path);
  const model = loadModelFromBuffer(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    tag,
  );

  console.log(`\n=== PROBE: holdem_${tag}.bin (${model.hiddenDim}x${model.numBlocks}, ${(buf.byteLength / 1024).toFixed(1)} KB) ===`);

  const spots: { name: string; state: HandState }[] = [
    {
      name: 'Pre BTN Open: AA',
      state: makeFixedState({ depthBB, hero: 'As Ah', villain: '7c 2d', board: '', buttonSeat: 0, actions: [] }),
    },
    {
      name: 'Pre BTN Open: 72o',
      state: makeFixedState({ depthBB, hero: '7c 2d', villain: 'Ks Qd', board: '', buttonSeat: 0, actions: [] }),
    },
    {
      name: 'Pre BB vs 2.5x Open: KK',
      state: makeFixedState({
        depthBB,
        hero: 'Ks Kh',
        villain: 'Ac Jd',
        board: '',
        buttonSeat: 1,
        actions: [{ type: 'raise', amount: 5 }],
      }),
    },
    {
      name: 'Pre BB vs 2.5x Open: 83o',
      state: makeFixedState({
        depthBB,
        hero: '8c 3d',
        villain: 'Ac Jd',
        board: '',
        buttonSeat: 1,
        actions: [{ type: 'raise', amount: 5 }],
      }),
    },
    {
      name: 'Flop IP C-Bet: Top Set (KK on K94r)',
      state: makeFixedState({
        depthBB,
        hero: 'Ks Kh',
        villain: 'Qh Jd',
        board: 'Kc 9d 4s',
        buttonSeat: 0,
        actions: [
          { type: 'raise', amount: 5 },
          { type: 'call' },
          { type: 'check' },
        ],
      }),
    },
    {
      name: 'Flop IP C-Bet: Air (65o on A K 9r)',
      state: makeFixedState({
        depthBB,
        hero: '6c 5d',
        villain: 'Ah 8d',
        board: 'As Kd 9c',
        buttonSeat: 0,
        actions: [
          { type: 'raise', amount: 5 },
          { type: 'call' },
          { type: 'check' },
        ],
      }),
    },
    {
      name: 'River Facing Pot Bet: Nut Flush',
      state: makeFixedState({
        depthBB,
        hero: 'Ah Qh',
        villain: 'Ks Kd',
        board: 'Kh 9h 4h 2c 7d',
        buttonSeat: 0,
        actions: [
          { type: 'raise', amount: 5 },
          { type: 'call' },
          { type: 'check' },
          { type: 'check' },
          { type: 'check' },
          { type: 'check' },
          { type: 'bet', amount: 10 },
        ],
      }),
    },
    {
      name: 'River Facing Pot Bet: 6-High Air',
      state: makeFixedState({
        depthBB,
        hero: '6c 5d',
        villain: 'As Kd',
        board: 'Kh 9s 4d 2c Js',
        buttonSeat: 0,
        actions: [
          { type: 'raise', amount: 5 },
          { type: 'call' },
          { type: 'check' },
          { type: 'check' },
          { type: 'check' },
          { type: 'check' },
          { type: 'bet', amount: 10 },
        ],
      }),
    },
  ];

  for (const sp of spots) {
    const specs = computeAbstractActions(sp.state, 0);
    const legal = specs.map((s) => s.legal);
    const feat = encodeFeatures(sp.state, 0, specs);
    const out = evalModel(model, feat, legal, 1.0);
    const summary = specs
      .filter((s) => s.legal)
      .map((s) => `${s.label}: ${(out.probs[s.index] * 100).toFixed(0)}% (${out.qValuesBB[s.index] >= 0 ? '+' : ''}${out.qValuesBB[s.index].toFixed(1)}bb)`)
      .join(' | ');
    console.log(`  ${sp.name.padEnd(36)} -> V=${out.stateValueBB.toFixed(1)}bb | ${summary}`);
  }
}

probeModel('25bb', 25);
probeModel('50bb', 50);
probeModel('100bb', 100);
probeModel('200bb', 200);
