import { createRng, shuffleDeck } from './cards';
import { chooseBotAction } from './ai';
import { analyzeSpot } from './coach';
import type { CoachAnalysis } from './coach';
import { applyAction, createHand, DEFAULT_CASH_CONFIG } from './game';
import type { HandState, SeatIndex } from './types';

export type SpotCategory = 'all' | 'preflop' | 'flop' | 'turn' | 'river';

export interface TrainingSpot {
  id: string;
  category: Exclude<SpotCategory, 'all'>;
  title: string;
  subtitle: string;
  state: HandState;
  heroSeat: SeatIndex;
  analysis: CoachAnalysis;
}

const TITLES: Record<Exclude<SpotCategory, 'all'>, string[]> = {
  preflop: ['BTN Open / Limp Decision', 'BB Defense vs Open', 'Facing a 3-Bet IP'],
  flop: ['Flop C-Bet Decision', 'Facing a Flop Continuation Bet', 'Dynamic Flop Texture'],
  turn: ['Turn Barrel or Check Back', 'Facing a Turn Double Barrel', 'Turn Draw & Pot Odds'],
  river: ['River Value vs Bluff', 'River Bluff-Catcher Decision', 'Thin River Value Spot'],
};

/**
 * Procedurally simulates a realistic HUNL hand until reaching a genuine decision on `targetStreet`,
 * then computes the live Coach GTO/EV solution for the user to drill against.
 */
export function generateTrainingSpot(
  category: SpotCategory = 'all',
  seed: number = Date.now() ^ Math.floor(Math.random() * 1e9),
): TrainingSpot {
  const rng = createRng(seed);
  const targets: Exclude<SpotCategory, 'all'>[] =
    category === 'all' ? ['preflop', 'flop', 'turn', 'river'] : [category];
  const targetStreet = targets[Math.floor(rng() * targets.length)];

  for (let attempt = 0; attempt < 45; attempt++) {
    const buttonSeat: SeatIndex = rng() < 0.5 ? 0 : 1;
    const effBB = rng() < 0.25 ? 50 : 100;
    const stack = effBB * 2;
    let state = createHand({
      handNumber: attempt + 1,
      config: { ...DEFAULT_CASH_CONFIG, startingStack: stack },
      buttonSeat,
      stacks: [stack, stack],
      names: ['Hero', 'Shark AI'],
      fixedDeck: shuffleDeck(rng),
    });

    const heroSeat: SeatIndex = 0;
    let steps = 0;
    while (!state.result && steps++ < 26) {
      if (state.street === targetStreet && state.toAct === heroSeat) {
        const analysis = analyzeSpot(state, heroSeat, { iterations: 12000 });
        if (analysis && analysis.candidates.length >= 2) {
          const pool = TITLES[targetStreet];
          const title = pool[Math.floor(rng() * pool.length)];
          const pos = heroSeat === state.buttonSeat ? 'BTN (IP)' : 'BB (OOP)';
          return {
            id: `spot_${seed}_${attempt}`,
            category: targetStreet,
            title,
            subtitle: `${pos} · ${effBB}bb effective · Pot ${(state.pot / state.bigBlind).toFixed(1)} bb`,
            state,
            heroSeat,
            analysis,
          };
        }
      }

      // Advance hand using GTO Neural/AI
      const act = chooseBotAction(state, 'gto', rng);
      state = applyAction(state, act);
      if (
        (targetStreet === 'preflop' && state.street !== 'preflop') ||
        (targetStreet === 'flop' && (state.street === 'turn' || state.street === 'river')) ||
        (targetStreet === 'turn' && state.street === 'river')
      ) {
        break;
      }
    }
  }

  // Deterministic fallback: preflop BTN open
  const fallbackState = createHand({
    handNumber: 1,
    config: DEFAULT_CASH_CONFIG,
    buttonSeat: 0,
    stacks: [200, 200],
    names: ['Hero', 'Shark AI'],
    rng,
  });
  const analysis = analyzeSpot(fallbackState, 0, { iterations: 12000 })!;
  return {
    id: `spot_fb_${seed}`,
    category: 'preflop',
    title: 'BTN Open Decision',
    subtitle: 'BTN (IP) · 100bb effective',
    state: fallbackState,
    heroSeat: 0,
    analysis,
  };
}
