import { createRng, shuffleDeck } from './cards';
import { chooseBotAction } from './ai';
import { analyzeSpot } from './coach';
import type { CoachAnalysis } from './coach';
import { analyzeBoard } from './equity';
import { applyAction, createHand, DEFAULT_CASH_CONFIG, getLegalActions } from './game';
import type { HandState, SeatIndex } from './types';

export type SpotCategory = 'all' | 'preflop' | 'flop' | 'turn' | 'river';
export type SpotPotType = 'all' | 'srp' | '3bp';
export type SpotPosition = 'all' | 'ip' | 'oop';
export type SpotStackDepth = 'all' | 25 | 50 | 100;
export type SpotBoardTexture = 'all' | 'dry' | 'wet' | 'paired' | 'monotone';

export interface SpotFilter {
  street: SpotCategory;
  potType?: SpotPotType;
  position?: SpotPosition;
  stackDepth?: SpotStackDepth;
  texture?: SpotBoardTexture;
}

export interface TrainingSpot {
  id: string;
  category: Exclude<SpotCategory, 'all'>;
  title: string;
  subtitle: string;
  tags: string[];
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

function countPreflopRaises(state: HandState): number {
  return state.actions.filter(
    (a) =>
      a.street === 'preflop' &&
      (a.type === 'raise' || a.type === 'bet' || a.type === 'all_in'),
  ).length;
}

function matchesTexture(state: HandState, texture: SpotBoardTexture): boolean {
  if (texture === 'all' || state.board.length < 3) return true;
  const tex = analyzeBoard(state.board);
  if (texture === 'monotone') return tex.monotone;
  if (texture === 'paired') return tex.paired;
  if (texture === 'wet') return tex.wetness >= 0.45;
  if (texture === 'dry') return tex.wetness < 0.35 && !tex.paired && !tex.monotone;
  return true;
}

function classifyPotType(state: HandState): 'SRP' | '3BP' | '4BP+' | 'Limped' {
  const raises = countPreflopRaises(state);
  if (raises >= 3) return '4BP+';
  if (raises === 2) return '3BP';
  if (raises === 1) return 'SRP';
  return 'Limped';
}

function matchesPotType(state: HandState, potType: SpotPotType, targetStreet: Exclude<SpotCategory, 'all'>): boolean {
  if (potType === 'all') return true;
  const raises = countPreflopRaises(state);
  if (potType === '3bp') {
    // On preflop, facing a 3-bet means 2 raises already happened
    return raises >= 2;
  }
  // SRP: exactly 1 raise (or on preflop, 0 or 1 raise before hero acts)
  return targetStreet === 'preflop' ? raises <= 1 : raises === 1;
}

/**
 * Procedurally simulates a realistic HUNL hand until reaching a genuine decision matching `filter`,
 * then computes the live Coach GTO/EV solution for the user to drill against.
 */
export function generateTrainingSpot(
  categoryOrFilter: SpotCategory | SpotFilter = 'all',
  seed: number = Date.now() ^ Math.floor(Math.random() * 1e9),
): TrainingSpot {
  const filter: Required<SpotFilter> =
    typeof categoryOrFilter === 'string'
      ? {
          street: categoryOrFilter,
          potType: 'all',
          position: 'all',
          stackDepth: 'all',
          texture: 'all',
        }
      : {
          street: categoryOrFilter.street,
          potType: categoryOrFilter.potType ?? 'all',
          position: categoryOrFilter.position ?? 'all',
          stackDepth: categoryOrFilter.stackDepth ?? 'all',
          texture: categoryOrFilter.texture ?? 'all',
        };

  const rng = createRng(seed);
  const targets: Exclude<SpotCategory, 'all'>[] =
    filter.street === 'all' ? ['preflop', 'flop', 'turn', 'river'] : [filter.street];
  const targetStreet = targets[Math.floor(rng() * targets.length)];

  // Try strict match first (up to 160 fast deck attempts), then gracefully relax texture/potType if needed
  const maxAttempts = 180;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const strictTexture = attempt < 130 ? filter.texture : 'all';
    const strictPotType = attempt < 155 ? filter.potType : 'all';

    const buttonSeat: SeatIndex =
      filter.position === 'ip'
        ? 0
        : filter.position === 'oop'
          ? 1
          : rng() < 0.5
            ? 0
            : 1;

    const effBB: 25 | 50 | 100 =
      filter.stackDepth !== 'all'
        ? filter.stackDepth
        : rng() < 0.2
          ? 25
          : rng() < 0.45
            ? 50
            : 100;

    const stack = effBB * 2;
    const deck = shuffleDeck(rng);

    // Fast pre-filter on flop texture BEFORE running any AI/neural sim!
    // In createHand: deck pops 4 hole cards, then flop pops 1 burn + 3 flop cards from the end.
    if (strictTexture !== 'all' && targetStreet !== 'preflop') {
      const flopPreview = [
        deck[deck.length - 6],
        deck[deck.length - 7],
        deck[deck.length - 8],
      ];
      const tex = analyzeBoard(flopPreview);
      const ok =
        (strictTexture === 'monotone' && tex.monotone) ||
        (strictTexture === 'paired' && tex.paired) ||
        (strictTexture === 'wet' && tex.wetness >= 0.45) ||
        (strictTexture === 'dry' && tex.wetness < 0.35 && !tex.paired && !tex.monotone);
      if (!ok) continue;
    }

    let state = createHand({
      handNumber: attempt + 1,
      config: { ...DEFAULT_CASH_CONFIG, startingStack: stack },
      buttonSeat,
      stacks: [stack, stack],
      names: ['Hero', 'Shark AI'],
      fixedDeck: deck,
    });

    const heroSeat: SeatIndex = 0;

    // Fast-track realistic 3-Bet Pot preflop line when user specifically filtered for 3BP!
    if (strictPotType === '3bp') {
      const openSize = Math.min(state.players[buttonSeat].stack, Math.round(state.bigBlind * 2.5));
      const threeBetSize = Math.min(
        state.players[buttonSeat === 0 ? 1 : 0].stack,
        Math.round(state.bigBlind * (effBB <= 25 ? 7 : 9)),
      );
      if (state.toAct === buttonSeat && openSize >= state.bigBlind * 2) {
        const legOpen = getLegalActions(state, state.toAct);
        if (legOpen.canRaise) {
          state = applyAction(state, {
            type: 'raise',
            amount: Math.max(legOpen.minRaiseTo, Math.min(legOpen.maxRaiseTo, openSize)),
          });
        }
      }
      if (!state.result && state.toAct !== null && state.street === 'preflop') {
        const leg3b = getLegalActions(state, state.toAct);
        if (leg3b.canRaise && threeBetSize >= leg3b.minRaiseTo) {
          state = applyAction(state, {
            type: 'raise',
            amount: Math.min(leg3b.maxRaiseTo, threeBetSize),
          });
        }
      }
      // If we want a postflop 3BP, BTN calls the 3-bet so we cleanly reach the flop!
      if (targetStreet !== 'preflop' && !state.result && state.toAct !== null && state.street === 'preflop') {
        const legCall = getLegalActions(state, state.toAct);
        if (legCall.canCall) {
          state = applyAction(state, { type: 'call' });
        }
      }
    }

    // Fast-track SRP when user specifically filtered for SRP on postflop
    if (strictPotType === 'srp' && targetStreet !== 'preflop') {
      const openSize = Math.min(state.players[buttonSeat].stack, Math.round(state.bigBlind * 2.5));
      if (state.toAct === buttonSeat) {
        const legOpen = getLegalActions(state, state.toAct);
        if (legOpen.canRaise) {
          state = applyAction(state, {
            type: 'raise',
            amount: Math.max(legOpen.minRaiseTo, Math.min(legOpen.maxRaiseTo, openSize)),
          });
        }
      }
      if (!state.result && state.toAct !== null && state.street === 'preflop') {
        const legCall = getLegalActions(state, state.toAct);
        if (legCall.canCall) {
          state = applyAction(state, { type: 'call' });
        }
      }
    }

    let steps = 0;
    while (!state.result && steps++ < 26) {
      if (
        state.street === targetStreet &&
        state.toAct === heroSeat &&
        matchesPotType(state, strictPotType, targetStreet) &&
        matchesTexture(state, strictTexture)
      ) {
        const analysis = analyzeSpot(state, heroSeat, { iterations: 12000 });
        if (analysis && analysis.candidates.length >= 2) {
          const pool = TITLES[targetStreet];
          const title = pool[Math.floor(rng() * pool.length)];
          const pos = heroSeat === state.buttonSeat ? 'BTN (IP)' : 'BB (OOP)';
          const potTag = classifyPotType(state);
          const boardTex = state.board.length >= 3 ? analyzeBoard(state.board) : null;
          const tags: string[] = [pos, `${effBB}bb`, potTag];
          if (boardTex) {
            if (boardTex.monotone) tags.push('Monotone');
            else if (boardTex.paired) tags.push('Paired');
            else if (boardTex.wetness >= 0.45) tags.push('Wet');
            else tags.push('Dry');
          }
          return {
            id: `spot_${seed}_${attempt}`,
            category: targetStreet,
            title,
            subtitle: `${pos} · ${potTag} · ${effBB}bb eff · Pot ${(state.pot / state.bigBlind).toFixed(1)} bb`,
            tags,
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
    subtitle: 'BTN (IP) · SRP · 100bb effective',
    tags: ['BTN (IP)', '100bb', 'SRP'],
    state: fallbackState,
    heroSeat: 0,
    analysis,
  };
}
