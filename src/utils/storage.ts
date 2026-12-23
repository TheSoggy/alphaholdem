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

  const history = [...prev.bbHistory, newNet].slice(-120);

  return {
    hands: prev.hands + 1,
    netBB: newNet,
    vpipHands: prev.vpipHands + (heroVpip ? 1 : 0),
    pfrHands: prev.pfrHands + (heroPfr ? 1 : 0),
    threeBetOpps: prev.threeBetOpps + (threeBetOpp ? 1 : 0),
    threeBetHands: prev.threeBetHands + (threeBet ? 1 : 0),
    cbetOpps: prev.cbetOpps + (cbetOpp ? 1 : 0),
    cbetHands: prev.cbetHands + (cbet ? 1 : 0),
    wentToShowdown: prev.wentToShowdown + (wentToShowdown ? 1 : 0),
    wonAtShowdown: prev.wonAtShowdown + (wonAtShowdown ? 1 : 0),
    bbHistory: history,
  };
}
