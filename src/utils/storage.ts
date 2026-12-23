import { computeHandVsHandEquity } from '../engine/equity';
import { createEmptyOpponentProfile } from '../engine/exploiter';
import type { OpponentProfile } from '../engine/exploiter';
import type {
  BotDifficulty,
  GameFormat,
  HandState,
  SavedHand,
  SeatIndex,
  SessionStats,
} from '../engine/types';
import { EMPTY_STATS } from '../engine/types';

export type FeltTheme = 'emerald' | 'midnight' | 'slate' | 'high-contrast';

export interface AppSettings {
  fourColor: boolean;
  displayBB: boolean;
  soundEnabled: boolean;
  showLiveCoachHint: boolean;
  allInRunoutDrama: boolean;
  difficulty: BotDifficulty;
  exploitStrength: number; // 0.6 (Subtle) | 1.0 (Balanced) | 1.45 (Ruthless)
  format: GameFormat;
  startingBB: 25 | 50 | 100 | 200;
  autoTopUp: boolean;
  playerName: string;
  syncKey: string;
  betPresets: [number, number, number];
  showRngPill: boolean;
  feltTheme: FeltTheme;
  liveGradeToast: boolean;
  runItTwice: boolean;
  bbAnte: boolean;
  straddleEnabled: boolean;
  bombPotEvery: 0 | 5 | 10;
}

export const DEFAULT_SETTINGS: AppSettings = {
  fourColor: true,
  displayBB: true,
  soundEnabled: true,
  showLiveCoachHint: false,
  allInRunoutDrama: true,
  difficulty: 'adaptive',
  exploitStrength: 1.0,
  format: 'cash',
  startingBB: 100,
  autoTopUp: true,
  playerName: 'Hero',
  syncKey: '',
  betPresets: [33, 66, 125],
  showRngPill: true,
  feltTheme: 'emerald',
  liveGradeToast: true,
  runItTwice: false,
  bbAnte: false,
  straddleEnabled: false,
  bombPotEvery: 0,
};

const SETTINGS_KEY = 'alphaholdem_settings_v2';
const HANDS_KEY = 'alphaholdem_hands_v1';
const STATS_KEY = 'alphaholdem_stats_v1';
const PROFILE_KEY = 'alphaholdem_profile_v1';

const VALID_DIFFS = new Set<string>(['gto', 'adaptive', 'nit', 'station', 'maniac']);

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    if (!VALID_DIFFS.has(parsed.difficulty)) parsed.difficulty = 'adaptive';
    return parsed;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota
  }
}

export function loadOpponentProfile(): OpponentProfile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return createEmptyOpponentProfile();
    return { ...createEmptyOpponentProfile(), ...JSON.parse(raw) };
  } catch {
    return createEmptyOpponentProfile();
  }
}

export function saveOpponentProfile(profile: OpponentProfile): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // ignore
  }
}

export function loadSavedHands(): SavedHand[] {
  try {
    const raw = localStorage.getItem(HANDS_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as SavedHand[];
  } catch {
    return [];
  }
}

export function persistSavedHands(hands: SavedHand[]): void {
  try {
    localStorage.setItem(HANDS_KEY, JSON.stringify(hands.slice(0, 80)));
  } catch {
    // ignore
  }
}

export function loadStats(): SessionStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return EMPTY_STATS;
    return { ...EMPTY_STATS, ...JSON.parse(raw) };
  } catch {
    return EMPTY_STATS;
  }
}

export function saveStats(stats: SessionStats): void {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    // ignore
  }
}

export function updateStatsWithHand(
  prev: SessionStats,
  hand: HandState,
  heroSeat: SeatIndex,
): SessionStats {
  if (!hand.result) return prev;
  const deltaBB = Math.round((hand.result.netChips[heroSeat] / hand.bigBlind) * 100) / 100;
  const newNet = Math.round((prev.netBB + deltaBB) * 100) / 100;

  const preDecisions = hand.actions.filter(
    (a) => a.street === 'preflop' && a.type !== 'post_sb' && a.type !== 'post_bb',
  );
  const heroVpip = preDecisions.some(
    (a) =>
      a.seat === heroSeat &&
      (a.type === 'call' || a.type === 'raise' || a.type === 'bet' || a.type === 'all_in'),
  );
  const heroPfr = preDecisions.some(
    (a) =>
      a.seat === heroSeat &&
      (a.type === 'raise' || a.type === 'bet' || a.type === 'all_in'),
  );

  let raisesBeforeHero = 0;
  let threeBetOpp = false;
  let threeBet = false;
  for (const a of preDecisions) {
    const isRaise = a.type === 'raise' || a.type === 'bet' || a.type === 'all_in';
    if (a.seat === heroSeat && raisesBeforeHero === 1) {
      threeBetOpp = true;
      if (isRaise) threeBet = true;
      break;
    }
    if (isRaise) raisesBeforeHero++;
  }

  let lastPreflopAgg: SeatIndex | null = null;
  for (const a of preDecisions) {
    if (a.type === 'raise' || a.type === 'bet' || a.type === 'all_in') {
      lastPreflopAgg = a.seat;
    }
  }
  const flopActions = hand.actions.filter((a) => a.street === 'flop');
  let cbetOpp = false;
  let cbet = false;
  if (lastPreflopAgg === heroSeat && flopActions.length > 0) {
    const firstHeroFlop = flopActions.find((a) => a.seat === heroSeat);
    const facedBetBefore = flopActions.some(
      (a) =>
        a.seat !== heroSeat &&
        (a.type === 'bet' || a.type === 'raise' || a.type === 'all_in') &&
        (!firstHeroFlop || a.id < firstHeroFlop.id),
    );
    if (firstHeroFlop && !facedBetBefore) {
      cbetOpp = true;
      if (firstHeroFlop.type === 'bet' || firstHeroFlop.type === 'all_in') {
        cbet = true;
      }
    }
  }

  const wentToShowdown = hand.result.reason === 'showdown';
  const wonAtShowdown = wentToShowdown && hand.result.winners.includes(heroSeat);

  // Compute All-In Adjusted EV delta (Yellow Line): if all-in occurred before River with both hands known
  let evDeltaBB = deltaBB;
  const oppSeat: SeatIndex = heroSeat === 0 ? 1 : 0;
  const hHole = hand.players[heroSeat].holeCards;
  const vHole = hand.players[oppSeat].holeCards;
  if (wentToShowdown && hHole && vHole) {
    const lastDec = [...hand.actions]
      .reverse()
      .find((a) => a.type !== 'post_sb' && a.type !== 'post_bb');
    const allInStreet = lastDec?.street ?? 'river';
    const boardLenAtAllIn =
      allInStreet === 'preflop' ? 0 : allInStreet === 'flop' ? 3 : allInStreet === 'turn' ? 4 : 5;
    if (boardLenAtAllIn < 5 && (hand.players[0].allIn || hand.players[1].allIn)) {
      const [eq] = computeHandVsHandEquity(hHole, vHole, hand.board.slice(0, boardLenAtAllIn), 1500);
      const totalPot = hand.result.payouts[0] + hand.result.payouts[1];
      const expectedChips = totalPot * eq - hand.players[heroSeat].handBet;
      evDeltaBB = Math.round((expectedChips / hand.bigBlind) * 100) / 100;
    }
  }

  const prevEv = prev.evAdjustedBB ?? prev.netBB;
  const newEv = Math.round((prevEv + evDeltaBB) * 100) / 100;
  const history = [...prev.bbHistory, newNet].slice(-120);
  const prevEvHist =
    Array.isArray(prev.evHistory) && prev.evHistory.length > 0 ? prev.evHistory : [...prev.bbHistory];
  const evHistory = [...prevEvHist, newEv].slice(-120);

  // Positional & Pot-Type P&L splits
  const isBtn = heroSeat === hand.buttonSeat;
  let preRaiseCount = 0;
  let maxPreBet = hand.bigBlind;
  for (const a of preDecisions) {
    if (
      a.type === 'raise' ||
      a.type === 'bet' ||
      (a.type === 'all_in' && a.streetTotal > maxPreBet)
    ) {
      preRaiseCount++;
      if (a.streetTotal > maxPreBet) maxPreBet = a.streetTotal;
    }
  }
  const is3BP = preRaiseCount >= 2;
  const isSRP = preRaiseCount === 1;

  return {
    hands: prev.hands + 1,
    netBB: newNet,
    evAdjustedBB: newEv,
    vpipHands: prev.vpipHands + (heroVpip ? 1 : 0),
    pfrHands: prev.pfrHands + (heroPfr ? 1 : 0),
    threeBetOpps: prev.threeBetOpps + (threeBetOpp ? 1 : 0),
    threeBetHands: prev.threeBetHands + (threeBet ? 1 : 0),
    cbetOpps: prev.cbetOpps + (cbetOpp ? 1 : 0),
    cbetHands: prev.cbetHands + (cbet ? 1 : 0),
    wentToShowdown: prev.wentToShowdown + (wentToShowdown ? 1 : 0),
    wonAtShowdown: prev.wonAtShowdown + (wonAtShowdown ? 1 : 0),
    bbHistory: history,
    evHistory,
    btnHands: (prev.btnHands ?? 0) + (isBtn ? 1 : 0),
    btnNetBB: Math.round(((prev.btnNetBB ?? 0) + (isBtn ? deltaBB : 0)) * 100) / 100,
    bbHands: (prev.bbHands ?? 0) + (!isBtn ? 1 : 0),
    bbNetBB: Math.round(((prev.bbNetBB ?? 0) + (!isBtn ? deltaBB : 0)) * 100) / 100,
    srpHands: (prev.srpHands ?? 0) + (isSRP ? 1 : 0),
    srpNetBB: Math.round(((prev.srpNetBB ?? 0) + (isSRP ? deltaBB : 0)) * 100) / 100,
    threeBetPotHands: (prev.threeBetPotHands ?? 0) + (is3BP ? 1 : 0),
    threeBetPotNetBB:
      Math.round(((prev.threeBetPotNetBB ?? 0) + (is3BP ? deltaBB : 0)) * 100) / 100,
    gtoDecisions: prev.gtoDecisions ?? 0,
    gtoOptimal: prev.gtoOptimal ?? 0,
    evLossByStreet: prev.evLossByStreet ?? { preflop: 0, flop: 0, turn: 0, river: 0 },
  };
}

export function recordLiveDecisionGrade(
  prev: SessionStats,
  street: 'preflop' | 'flop' | 'turn' | 'river',
  isOptimal: boolean,
  evLossBB: number,
): SessionStats {
  const bySt = {
    preflop: prev.evLossByStreet?.preflop ?? 0,
    flop: prev.evLossByStreet?.flop ?? 0,
    turn: prev.evLossByStreet?.turn ?? 0,
    river: prev.evLossByStreet?.river ?? 0,
  };
  bySt[street] = Math.round((bySt[street] + Math.max(0, evLossBB)) * 100) / 100;
  return {
    ...prev,
    gtoDecisions: (prev.gtoDecisions ?? 0) + 1,
    gtoOptimal: (prev.gtoOptimal ?? 0) + (isOptimal ? 1 : 0),
    evLossByStreet: bySt,
  };
}
