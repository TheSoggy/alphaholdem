import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  Flame,
  FlaskConical,
  Loader2,
  Play,
  Share2,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trophy,
  Users,
  XCircle,
} from 'lucide-react';
import { auditPlayerAction } from '../engine/coach';
import type { ActionAudit, CoachAnalysis, CoachCandidate } from '../engine/coach';
import { generateLeakReport } from '../engine/exploiter';
import type { OpponentProfile } from '../engine/exploiter';
import { applyAction, createHand, DEFAULT_CASH_CONFIG, formatPotChips } from '../engine/game';
import { generateSixMaxSpot } from '../engine/multiway';
import type { SixMaxTrainingSpot } from '../engine/multiway';
import type {
  SpotBoardTexture,
  SpotCategory,
  SpotFilter,
  SpotPosition,
  SpotPotType,
  SpotStackDepth,
  TrainingSpot,
} from '../engine/spots';
import type { HandState } from '../engine/types';
import { fetchDailyLeaderboard, submitDailyScore } from '../net/lobbyClient';
import type { DailyScoreEntry } from '../net/lobbyClient';
import { engineClient } from '../worker/engineClient';
import { PlayingCard } from './PlayingCard';
import type { SpotLabPreset } from './SpotLab';

interface SpotTrainerProps {
  fourColor: boolean;
  playerName?: string;
  heroProfile?: OpponentProfile;
  onOpenInSpotLab?: (preset: SpotLabPreset) => void;
}

type TrainerMode = 'single' | 'daily' | 'full_hand' | 'six_max';

const STUDY_PACKS: { id: string; label: string; filter: SpotFilter }[] = [
  { id: '3bp_oop', label: '3-Bet Pots OOP', filter: { street: 'flop', potType: '3bp', position: 'oop', stackDepth: 100, texture: 'all' } },
  { id: 'monotone', label: 'Monotone Flops', filter: { street: 'flop', potType: 'all', position: 'all', stackDepth: 100, texture: 'monotone' } },
  { id: 'river_bc', label: 'River Bluff-Catch', filter: { street: 'river', potType: 'all', position: 'all', stackDepth: 100, texture: 'all' } },
  { id: 'paired', label: 'Paired Boards', filter: { street: 'flop', potType: 'all', position: 'all', stackDepth: 100, texture: 'paired' } },
  { id: 'short25', label: '25bb Short-Stack', filter: { street: 'all', potType: 'all', position: 'all', stackDepth: 25, texture: 'all' } },
];

const DAILY_FILTERS: SpotFilter[] = [
  { street: 'preflop', potType: 'all', position: 'all', stackDepth: 100, texture: 'all' },
  { street: 'flop', potType: 'srp', position: 'ip', stackDepth: 100, texture: 'dry' },
  { street: 'flop', potType: '3bp', position: 'oop', stackDepth: 100, texture: 'wet' },
  { street: 'turn', potType: 'all', position: 'all', stackDepth: 100, texture: 'all' },
  { street: 'river', potType: 'all', position: 'all', stackDepth: 100, texture: 'all' },
];

function dailySeedFor(dateKey: string, idx: number): number {
  let h = 2166136261;
  const s = `${dateKey}#spot#${idx}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}

const CATEGORIES: { id: SpotCategory; label: string }[] = [
  { id: 'all', label: 'All Streets' },
  { id: 'preflop', label: 'Preflop' },
  { id: 'flop', label: 'Flop' },
  { id: 'turn', label: 'Turn' },
  { id: 'river', label: 'River' },
];

const POT_TYPES: { id: SpotPotType; label: string }[] = [
  { id: 'all', label: 'Any Pot' },
  { id: 'srp', label: 'SRP' },
  { id: '3bp', label: '3-Bet Pot' },
];

const POSITIONS: { id: SpotPosition; label: string }[] = [
  { id: 'all', label: 'Both Pos' },
  { id: 'ip', label: 'BTN (IP)' },
  { id: 'oop', label: 'BB (OOP)' },
];

const STACKS: { id: SpotStackDepth; label: string }[] = [
  { id: 'all', label: 'Any BB' },
  { id: 25, label: '25bb' },
  { id: 50, label: '50bb' },
  { id: 100, label: '100bb' },
];

const TEXTURES: { id: SpotBoardTexture; label: string }[] = [
  { id: 'all', label: 'Any Board' },
  { id: 'dry', label: 'Dry' },
  { id: 'wet', label: 'Wet' },
  { id: 'paired', label: 'Paired' },
  { id: 'monotone', label: 'Monotone' },
];

function filterFromLeakTitle(title: string): SpotFilter {
  const t = title.toLowerCase();
  if (t.includes('3-bet')) return { street: 'preflop', potType: '3bp', position: 'all', stackDepth: 100, texture: 'all' };
  if (t.includes('big blind') || t.includes('bb')) return { street: 'preflop', potType: 'srp', position: 'oop', stackDepth: 100, texture: 'all' };
  if (t.includes('flop') || t.includes('c-bet')) return { street: 'flop', potType: 'srp', position: 'all', stackDepth: 100, texture: 'all' };
  if (t.includes('turn')) return { street: 'turn', potType: 'all', position: 'all', stackDepth: 100, texture: 'all' };
  if (t.includes('river')) return { street: 'river', potType: 'all', position: 'all', stackDepth: 100, texture: 'all' };
  return { street: 'all', potType: 'all', position: 'all', stackDepth: 100, texture: 'all' };
}

function spotStateToLabPreset(state: HandState, heroSeat: 0 | 1): SpotLabPreset | null {
  const hole = state.players[heroSeat].holeCards;
  if (!hole) return null;
  const bb = state.bigBlind;
  const effRaw = Math.min(state.startingStacks[0], state.startingStacks[1]) / bb;
  const effStackBB: 25 | 50 | 100 | 200 =
    effRaw <= 36 ? 25 : effRaw <= 72 ? 50 : effRaw <= 145 ? 100 : 200;
  const facing = Math.max(0, (state.currentBet - state.players[heroSeat].streetBet) / bb);
  return {
    id: Date.now(),
    heroCards: hole,
    board: state.board,
    heroIsBtn: heroSeat === state.buttonSeat,
    effStackBB,
    potBB: Math.max(2, Math.round(state.pot / bb)),
    facingBetBB: Math.round(facing),
    initialTab: state.board.length >= 3 ? 'range' : 'hero',
  };
}

export const SpotTrainer: React.FC<SpotTrainerProps> = ({
  fourColor,
  playerName = 'Hero',
  heroProfile,
  onOpenInSpotLab,
}) => {
  const [trainerMode, setTrainerMode] = useState<TrainerMode>('single');

  // Daily 5-Spot GTO Challenge state
  const todayKey = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [dailyIdx, setDailyIdx] = useState(0);
  const [dailySpot, setDailySpot] = useState<TrainingSpot | null>(null);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyPicked, setDailyPicked] = useState<CoachCandidate | null>(null);
  const [dailyResults, setDailyResults] = useState<
    { grade: ActionAudit['grade']; evLossBB: number; emoji: string }[]
  >([]);
  const [dailyBoard, setDailyBoard] = useState<DailyScoreEntry[]>([]);
  const [dailyCopied, setDailyCopied] = useState(false);

  // Single-spot state
  const [category, setCategory] = useState<SpotCategory>('all');
  const [potType, setPotType] = useState<SpotPotType>('all');
  const [position, setPosition] = useState<SpotPosition>('all');
  const [stackDepth, setStackDepth] = useState<SpotStackDepth>('all');
  const [texture, setTexture] = useState<SpotBoardTexture>('all');
  const [showFilters, setShowFilters] = useState(true);
  const [activeLeakBanner, setActiveLeakBanner] = useState<string | null>(null);

  const [spot, setSpot] = useState<TrainingSpot | null>(null);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<CoachCandidate | null>(null);
  const [audit, setAudit] = useState<ActionAudit | null>(null);

  // Full-Hand Drill state (Preflop -> River graded live!)
  const [drillHand, setDrillHand] = useState<HandState | null>(null);
  const [drillAnalysis, setDrillAnalysis] = useState<CoachAnalysis | null>(null);
  const [drillBusy, setDrillBusy] = useState(false);
  const [drillGrades, setDrillGrades] = useState<
    { street: string; chosen: string; best: string; grade: ActionAudit['grade']; evLossBB: number }[]
  >([]);

  // 6-Max Spot state
  const [sixSpot, setSixSpot] = useState<SixMaxTrainingSpot | null>(null);
  const [sixPickedId, setSixPickedId] = useState<string | null>(null);

  // Cumulative session scorebar
  const [solved, setSolved] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [streak, setStreak] = useState(0);
  const [totalEvLoss, setTotalEvLoss] = useState(0);

  const topLeaks = useMemo(
    () => (heroProfile ? generateLeakReport(heroProfile) : []),
    [heroProfile],
  );

  const activeFilter: SpotFilter = useMemo(
    () => ({
      street: category,
      potType,
      position,
      stackDepth,
      texture: category === 'preflop' ? 'all' : texture,
    }),
    [category, potType, position, stackDepth, texture],
  );

  const activeFilterCount =
    (potType !== 'all' ? 1 : 0) +
    (position !== 'all' ? 1 : 0) +
    (stackDepth !== 'all' ? 1 : 0) +
    (category !== 'preflop' && texture !== 'all' ? 1 : 0);

  const loadNextSpot = useCallback((flt: SpotFilter) => {
    setLoading(true);
    setPicked(null);
    setAudit(null);
    engineClient
      .generateSpot(flt.street, Date.now() ^ Math.floor(Math.random() * 1e9), flt)
      .then((next) => {
        setSpot(next);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (trainerMode === 'single') {
      loadNextSpot(activeFilter);
    }
  }, [trainerMode, activeFilter, loadNextSpot]);

  // Load deterministic Daily 5-Spot Challenge spot + leaderboard
  useEffect(() => {
    if (trainerMode !== 'daily') return;
    fetchDailyLeaderboard(todayKey).then(setDailyBoard).catch(() => {});
    if (dailyIdx >= 5) return;
    let cancelled = false;
    setDailyLoading(true);
    setDailyPicked(null);
    const flt = DAILY_FILTERS[dailyIdx];
    engineClient
      .generateSpot(flt.street, dailySeedFor(todayKey, dailyIdx), flt)
      .then((sp) => {
        if (!cancelled) {
          setDailySpot(sp);
          setDailyLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setDailyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [trainerMode, dailyIdx, todayKey]);

  const shuffledDailyCandidates = useMemo(() => {
    if (!dailySpot) return [];
    const arr = [...dailySpot.analysis.candidates];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }, [dailySpot?.id]);

  const handleDailyChoose = (cand: CoachCandidate) => {
    if (!dailySpot || dailyPicked) return;
    const res = auditPlayerAction(dailySpot.analysis, {
      type: cand.action.type,
      streetTotal: cand.action.amount,
    });
    const emoji =
      res.grade === 'Best' || res.grade === 'Good'
        ? '🟩'
        : res.grade === 'Inaccuracy'
          ? '🟨'
          : '🟥';
    setDailyPicked(cand);
    const nextRes = [...dailyResults, { grade: res.grade, evLossBB: res.evLossBB, emoji }];
    setDailyResults(nextRes);
    if (nextRes.length === 5) {
      const okCount = nextRes.filter((r) => r.emoji === '🟩').length;
      const scorePct = Math.round((okCount / 5) * 100);
      const evLossBB =
        Math.round(nextRes.reduce((acc, r) => acc + r.evLossBB, 0) * 100) / 100;
      const emojis = nextRes.map((r) => r.emoji).join('');
      submitDailyScore({
        date: todayKey,
        name: playerName.trim() || 'Hero',
        scorePct,
        evLossBB,
        emojis,
      })
        .then(setDailyBoard)
        .catch(() => {});
    }
  };

  // Start / advance Full-Hand GTO Drill
  const startNewFullHand = useCallback(() => {
    const btn: 0 | 1 = Math.random() < 0.5 ? 0 : 1;
    const fresh = createHand({
      handNumber: Math.floor(Math.random() * 900) + 100,
      config: DEFAULT_CASH_CONFIG,
      buttonSeat: btn,
      stacks: [200, 200],
      names: ['Hero', 'GTO Solution'],
    });
    setDrillGrades([]);
    setDrillAnalysis(null);
    setDrillHand(fresh);
  }, []);

  useEffect(() => {
    if (trainerMode === 'full_hand' && !drillHand) {
      startNewFullHand();
    }
  }, [trainerMode, drillHand, startNewFullHand]);

  // Step GTO villain & analyze Hero turn inside Full-Hand Drill
  useEffect(() => {
    if (trainerMode !== 'full_hand' || !drillHand || drillHand.result) return;
    let cancelled = false;

    if (drillHand.toAct === 1) {
      setDrillBusy(true);
      engineClient
        .getBotAction(drillHand, 'gto')
        .then((act) => {
          if (cancelled) return;
          setTimeout(() => {
            if (!cancelled) {
              setDrillHand((cur) => (cur && !cur.result && cur.toAct === 1 ? applyAction(cur, act) : cur));
              setDrillBusy(false);
            }
          }, 260);
        })
        .catch(() => {
          if (!cancelled) setDrillBusy(false);
        });
    } else if (drillHand.toAct === 0) {
      setDrillBusy(true);
      engineClient
        .analyzeSpot(drillHand, 0, { iterations: 12000, mode: 'gto' })
        .then((res) => {
          if (!cancelled) {
            setDrillAnalysis(res);
            setDrillBusy(false);
          }
        })
        .catch(() => {
          if (!cancelled) setDrillBusy(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [trainerMode, drillHand]);

  const handleFullHandPick = (cand: CoachCandidate) => {
    if (!drillHand || !drillAnalysis || drillHand.toAct !== 0 || drillHand.result) return;
    const res = auditPlayerAction(drillAnalysis, {
      type: cand.action.type,
      streetTotal: cand.action.amount,
    });
    setDrillGrades((prev) => [
      ...prev,
      {
        street: drillHand.street,
        chosen: cand.label,
        best: res.bestLabel,
        grade: res.grade,
        evLossBB: res.evLossBB,
      },
    ]);
    setSolved((s) => s + 1);
    if (res.grade === 'Best' || res.grade === 'Good') {
      setCorrect((c) => c + 1);
      setStreak((st) => st + 1);
    } else {
      setStreak(0);
    }
    setTotalEvLoss((e) => Math.round((e + res.evLossBB) * 100) / 100);
    setDrillAnalysis(null);
    setDrillHand((cur) => (cur && !cur.result && cur.toAct === 0 ? applyAction(cur, cand.action) : cur));
  };

  // Load 6-Max spot
  const loadNextSixMax = useCallback(() => {
    setSixPickedId(null);
    setSixSpot(generateSixMaxSpot(Date.now() ^ Math.floor(Math.random() * 1e9)));
  }, []);

  useEffect(() => {
    if (trainerMode === 'six_max' && !sixSpot) {
      loadNextSixMax();
    }
  }, [trainerMode, sixSpot, loadNextSixMax]);

  const shuffledCandidates = useMemo(() => {
    if (!spot) return [];
    const arr = [...spot.analysis.candidates];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }, [spot?.id]);

  const shuffledFullHandCandidates = useMemo(() => {
    if (!drillAnalysis) return [];
    const arr = [...drillAnalysis.candidates];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }, [drillAnalysis]);

  const shuffledSixOptions = useMemo(() => {
    if (!sixSpot) return [];
    const arr = [...sixSpot.options];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }, [sixSpot?.id]);

  const handleChoose = (cand: CoachCandidate) => {
    if (!spot || picked) return;
    const res = auditPlayerAction(spot.analysis, {
      type: cand.action.type,
      streetTotal: cand.action.amount,
    });
    setPicked(cand);
    setAudit(res);
    setSolved((s) => s + 1);
    const isGood = res.grade === 'Best' || res.grade === 'Good';
    if (isGood) {
      setCorrect((c) => c + 1);
      setStreak((st) => st + 1);
    } else {
      setStreak(0);
    }
    setTotalEvLoss((e) => Math.round((e + res.evLossBB) * 100) / 100);
  };

  const handleDrillTopLeak = () => {
    const top = topLeaks[0];
    if (!top) return;
    const flt = filterFromLeakTitle(top.title);
    setTrainerMode('single');
    setCategory(flt.street);
    setPotType(flt.potType ?? 'all');
    setPosition(flt.position ?? 'all');
    setStackDepth(flt.stackDepth ?? 'all');
    setTexture(flt.texture ?? 'all');
    setActiveLeakBanner(`Drilling your top leak: ${top.title} — ${top.howToFix}`);
  };

  const accuracy = solved > 0 ? Math.round((correct / solved) * 100) : 0;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3">
      <div className="max-w-2xl mx-auto space-y-2.5 pb-20 sm:pb-6">
        {/* Mode Switcher + Scorebar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10 overflow-x-auto">
            <button
              type="button"
              onClick={() => setTrainerMode('single')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                trainerMode === 'single'
                  ? 'bg-[#f5c430] text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Target className="w-3.5 h-3.5" /> Single Spot
            </button>
            <button
              type="button"
              onClick={() => setTrainerMode('daily')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                trainerMode === 'daily'
                  ? 'bg-[#f5c430] text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" /> Daily 5
            </button>
            <button
              type="button"
              onClick={() => setTrainerMode('full_hand')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                trainerMode === 'full_hand'
                  ? 'bg-[#f5c430] text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Play className="w-3.5 h-3.5" /> Full-Hand
            </button>
            <button
              type="button"
              onClick={() => setTrainerMode('six_max')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                trainerMode === 'six_max'
                  ? 'bg-[#f5c430] text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" /> 6-Max
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs font-bold">
            {topLeaks.length > 0 && (
              <button
                type="button"
                onClick={handleDrillTopLeak}
                className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 flex items-center gap-1 cursor-pointer"
                title={`Target your #1 Bayesian leak: ${topLeaks[0].title}`}
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Drill My Leak
              </button>
            )}
            <span className="px-2.5 py-1 rounded-lg bg-[#1c2029] border border-white/10 text-emerald-400 tabular-nums">
              {accuracy}% ({correct}/{solved})
            </span>
            <span className="px-2 py-1 rounded-lg bg-[#1c2029] border border-white/10 text-amber-300 flex items-center gap-1 tabular-nums">
              <Flame className="w-3.5 h-3.5" />
              {streak}
            </span>
            <span className="hidden sm:inline-block px-2.5 py-1 rounded-lg bg-[#1c2029] border border-white/10 text-slate-300 tabular-nums">
              -{totalEvLoss.toFixed(1)}bb
            </span>
          </div>
        </div>

        {/* MODE 1: SINGLE SPOT WITH CURATED STUDY PACKS, GRANULAR FILTERS & LEAK TARGETING */}
        {trainerMode === 'single' && (
          <>
            {/* Curated Study Packs */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0">
                Packs:
              </span>
              {STUDY_PACKS.map((pk) => (
                <button
                  key={pk.id}
                  type="button"
                  onClick={() => {
                    setCategory(pk.filter.street);
                    setPotType(pk.filter.potType ?? 'all');
                    setPosition(pk.filter.position ?? 'all');
                    setStackDepth(pk.filter.stackDepth ?? 'all');
                    setTexture(pk.filter.texture ?? 'all');
                    setActiveLeakBanner(`Study Pack: ${pk.label}`);
                  }}
                  className="px-2.5 py-1 rounded-full bg-[#1c2029] hover:bg-white/10 border border-white/10 text-[11px] font-bold text-slate-200 whitespace-nowrap cursor-pointer"
                >
                  {pk.label}
                </button>
              ))}
            </div>

            {activeLeakBanner && (
              <div className="rounded-xl bg-rose-500/12 border border-rose-400/35 px-3 py-2 flex items-center justify-between gap-2 text-xs text-rose-200">
                <span>{activeLeakBanner}</span>
                <button
                  type="button"
                  onClick={() => setActiveLeakBanner(null)}
                  className="text-[10px] font-bold text-rose-300 hover:text-white cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10 overflow-x-auto">
                {CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategory(c.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer ${
                      category === c.id
                        ? 'bg-[#f5c430] text-[#13161c]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className={`px-2.5 py-1 rounded-lg border text-xs font-bold flex items-center gap-1 cursor-pointer ${
                  activeFilterCount > 0
                    ? 'bg-sky-500/15 border-sky-400/40 text-sky-300'
                    : 'bg-[#1c2029] border-white/10 text-slate-300 hover:text-white'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </button>
            </div>

            {showFilters && (
              <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                    {POT_TYPES.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPotType(p.id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                          potType === p.id
                            ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                    {POSITIONS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPosition(p.id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                          position === p.id
                            ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                    {STACKS.map((s) => (
                      <button
                        key={String(s.id)}
                        type="button"
                        onClick={() => setStackDepth(s.id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                          stackDepth === s.id
                            ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  {category !== 'preflop' && (
                    <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                      {TEXTURES.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setTexture(t.id)}
                          className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                            texture === t.id
                              ? 'bg-purple-500/25 text-purple-200 border border-purple-400/40'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPotType('all');
                        setPosition('all');
                        setStackDepth('all');
                        setTexture('all');
                        setActiveLeakBanner(null);
                      }}
                      className="text-[11px] font-bold text-slate-400 hover:text-white px-2 py-1 cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            )}

            {loading || !spot ? (
              <div className="rounded-3xl bg-[#1c2029] border border-white/10 py-20 flex flex-col items-center justify-center gap-2 text-slate-400">
                <Loader2 className="w-6 h-6 animate-spin text-[#f5c430]" />
                <span className="text-xs font-semibold">Generating filtered HUNL spot & GTO EVs...</span>
              </div>
            ) : (
              <div className="rounded-3xl bg-[#1c2029] border border-white/10 overflow-hidden">
                <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-[#171b23]">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <Target className="w-4 h-4 text-[#f5c430]" />
                      <h2 className="text-sm sm:text-base font-bold text-white">{spot.title}</h2>
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">{spot.subtitle}</p>
                  </div>
                  <div className="flex items-center gap-1 flex-wrap justify-end">
                    {(spot.tags ?? []).map((tag) => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 rounded-full bg-white/8 text-[10px] font-bold text-slate-200"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="felt-oval mx-3 sm:mx-4 my-3 rounded-3xl border border-white/12 p-4 flex flex-col items-center gap-3">
                  <div className="flex items-center gap-2 flex-wrap justify-center">
                    <span className="px-3 py-1 rounded-full bg-black/40 border border-[#f5c430]/35 text-xs font-black text-[#f5c430] tabular-nums">
                      Pot {formatPotChips(spot.state.pot, spot.state.bigBlind)}
                    </span>
                    {spot.state.currentBet > spot.state.players[spot.heroSeat].streetBet && (
                      <span className="px-3 py-1 rounded-full bg-rose-500/20 border border-rose-400/40 text-xs font-bold text-rose-200 tabular-nums">
                        Facing{' '}
                        {formatPotChips(
                          spot.state.currentBet - spot.state.players[spot.heroSeat].streetBet,
                          spot.state.bigBlind,
                        )}
                      </span>
                    )}
                    <span className="px-2.5 py-1 rounded-full bg-black/35 text-xs font-semibold text-slate-200 tabular-nums">
                      SPR {spot.analysis.spr}
                    </span>
                  </div>

                  <div className="flex items-center justify-center gap-1.5 sm:gap-2">
                    {[0, 1, 2, 3, 4].map((i) =>
                      spot.state.board[i] !== undefined ? (
                        <PlayingCard
                          key={i}
                          card={spot.state.board[i]}
                          size="board"
                          fourColor={fourColor}
                          noAnimate
                        />
                      ) : (
                        <PlayingCard key={i} emptySlot size="board" />
                      ),
                    )}
                  </div>

                  <div className="flex items-center gap-3 pt-1">
                    <div className="flex gap-1.5">
                      <PlayingCard
                        card={spot.state.players[spot.heroSeat].holeCards![0]}
                        size="hero"
                        fourColor={fourColor}
                        noAnimate
                      />
                      <PlayingCard
                        card={spot.state.players[spot.heroSeat].holeCards![1]}
                        size="hero"
                        fourColor={fourColor}
                        noAnimate
                      />
                    </div>
                    <div className="text-left">
                      <div className="text-xs font-bold text-[#f5c430]">
                        Hero ({spot.heroSeat === spot.state.buttonSeat ? 'BTN · IP' : 'BB · OOP'})
                      </div>
                      <div className="text-xs text-white font-semibold">
                        {spot.analysis.handLabel}
                      </div>
                      {spot.analysis.drawLabel && (
                        <div className="text-[11px] text-emerald-300 font-medium">
                          {spot.analysis.drawLabel}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="px-4 pb-2 flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                    Line:
                  </span>
                  {spot.state.actions
                    .filter((a) => a.type !== 'post_sb' && a.type !== 'post_bb')
                    .slice(-6)
                    .map((a) => (
                      <span
                        key={a.id}
                        className="px-2 py-0.5 rounded bg-white/8 text-[11px] text-slate-200"
                      >
                        <span className="text-slate-400">
                          {a.seat === spot.heroSeat ? 'Hero' : 'Vil'}:
                        </span>{' '}
                        {a.type}
                        {a.added > 0 ? ` ${formatPotChips(a.streetTotal, spot.state.bigBlind)}` : ''}
                      </span>
                    ))}
                </div>

                <div className="p-4 pt-2 space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {shuffledCandidates.map((cand) => {
                      const isPicked = picked?.id === cand.id;
                      const revealed = picked !== null;
                      const freqPct = Math.round(cand.freq * 100);
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          disabled={revealed}
                          onClick={() => handleChoose(cand)}
                          className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:cursor-default ${
                            !revealed
                              ? 'bg-[#13161c] hover:bg-white/8 border-white/12 hover:border-[#f5c430]/50'
                              : cand.isBest
                                ? 'bg-emerald-500/15 border-emerald-400/60'
                                : isPicked
                                  ? 'bg-rose-500/15 border-rose-400/60'
                                  : 'bg-[#13161c]/70 border-white/8 opacity-75'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-bold text-white flex items-center gap-1.5">
                              {revealed && cand.isBest && (
                                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                              )}
                              {revealed && isPicked && !cand.isBest && (
                                <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                              )}
                              {cand.label}
                            </span>
                            {revealed && (
                              <span className="text-xs font-black tabular-nums text-slate-200">
                                {cand.evBB >= 0 ? '+' : ''}
                                {cand.evBB.toFixed(2)} bb · {freqPct}%
                              </span>
                            )}
                          </div>
                          {revealed && (
                            <div className="mt-2 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                              <div
                                className={`h-full ${cand.isBest ? 'bg-emerald-400' : 'bg-sky-400/70'}`}
                                style={{ width: `${Math.max(2, freqPct)}%` }}
                              />
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {picked && audit && (
                    <div className="rounded-2xl bg-[#13161c] border border-white/12 p-3.5 space-y-2.5 animate-sheet-up">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <Sparkles className="w-4 h-4 text-[#f5c430]" />
                          <span className="text-sm font-black text-white">
                            {audit.grade}
                            {audit.evLossBB > 0
                              ? ` (-${audit.evLossBB.toFixed(2)} bb vs best)`
                              : ' — Optimal line!'}
                          </span>
                        </div>
                        <span className="text-xs font-semibold text-emerald-300 tabular-nums">
                          Equity vs Range: {spot.analysis.equityPct}%
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        {spot.analysis.summary}
                      </p>
                      <div className="flex items-center gap-2">
                        {onOpenInSpotLab && (
                          <button
                            type="button"
                            onClick={() => {
                              const preset = spotStateToLabPreset(spot.state, spot.heroSeat);
                              if (preset) onOpenInSpotLab(preset);
                            }}
                            className="px-3 py-2.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 font-bold text-xs flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <FlaskConical className="w-3.5 h-3.5" /> Spot Lab
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => loadNextSpot(activeFilter)}
                          className="flex-1 py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-1 cursor-pointer"
                        >
                          Next Spot <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {/* MODE 1B: DAILY 5-SPOT GLOBAL GTO CHALLENGE */}
        {trainerMode === 'daily' && (
          <div className="space-y-3">
            <div className="rounded-3xl bg-[#1c2029] border border-white/10 overflow-hidden">
              <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-[#171b23]">
                <div>
                  <h2 className="text-sm sm:text-base font-black text-white flex items-center gap-1.5">
                    <CalendarDays className="w-4 h-4 text-[#f5c430]" /> Daily 5-Spot GTO Gauntlet · {todayKey}
                  </h2>
                  <p className="text-xs text-slate-400">
                    Same 5 deterministic spots worldwide today · Compare scores on the global leaderboard
                  </p>
                </div>
                <div className="flex items-center gap-1 text-base">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <span key={i}>{dailyResults[i]?.emoji ?? '⬜'}</span>
                  ))}
                </div>
              </div>

              {dailyResults.length >= 5 ? (
                <div className="p-5 space-y-4 text-center">
                  <div className="text-3xl">{dailyResults.map((r) => r.emoji).join('')}</div>
                  <div>
                    <div className="text-xl font-black text-white">
                      {Math.round(
                        (dailyResults.filter((r) => r.emoji === '🟩').length / 5) * 100,
                      )}
                      % GTO Accuracy
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                      Total EV Lost: -
                      {dailyResults.reduce((a, b) => a + b.evLossBB, 0).toFixed(2)} bb across 5 spots
                    </div>
                  </div>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const pct = Math.round(
                          (dailyResults.filter((r) => r.emoji === '🟩').length / 5) * 100,
                        );
                        const ev = dailyResults.reduce((a, b) => a + b.evLossBB, 0).toFixed(1);
                        const shareText = `AlphaHoldem Daily GTO · ${todayKey}\n${dailyResults
                          .map((r) => r.emoji)
                          .join('')} ${pct}% · -${ev}bb EV\nhttps://alphaholdem.pages.dev`;
                        navigator.clipboard?.writeText(shareText).then(() => {
                          setDailyCopied(true);
                          setTimeout(() => setDailyCopied(false), 1800);
                        });
                      }}
                      className="px-4 py-2 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      {dailyCopied ? <Check className="w-3.5 h-3.5" /> : <Share2 className="w-3.5 h-3.5" />}
                      {dailyCopied ? 'Result Copied!' : 'Share Result Grid'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDailyIdx(0);
                        setDailyResults([]);
                        setDailyPicked(null);
                      }}
                      className="px-3.5 py-2 rounded-xl bg-white/8 hover:bg-white/15 text-xs font-bold text-slate-200 cursor-pointer"
                    >
                      Replay Today
                    </button>
                  </div>
                </div>
              ) : dailyLoading || !dailySpot ? (
                <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
                  <Loader2 className="w-6 h-6 animate-spin text-[#f5c430]" />
                  <span className="text-xs">Loading Daily Spot #{dailyIdx + 1} / 5...</span>
                </div>
              ) : (
                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs text-slate-300">
                    <span className="font-bold text-white">
                      Spot #{dailyIdx + 1} / 5 · {dailySpot.title}
                    </span>
                    <span className="text-slate-400">{dailySpot.subtitle}</span>
                  </div>

                  <div className="felt-oval rounded-2xl border border-white/12 p-3.5 flex flex-col items-center gap-2.5">
                    <div className="flex items-center gap-2">
                      <span className="px-3 py-0.5 rounded-full bg-black/45 border border-[#f5c430]/35 text-xs font-black text-[#f5c430] tabular-nums">
                        Pot {formatPotChips(dailySpot.state.pot, dailySpot.state.bigBlind)}
                      </span>
                      {dailySpot.state.currentBet >
                        dailySpot.state.players[dailySpot.heroSeat].streetBet && (
                        <span className="px-2.5 py-0.5 rounded-full bg-rose-500/20 border border-rose-400/40 text-xs font-bold text-rose-200">
                          Facing{' '}
                          {formatPotChips(
                            dailySpot.state.currentBet -
                              dailySpot.state.players[dailySpot.heroSeat].streetBet,
                            dailySpot.state.bigBlind,
                          )}
                        </span>
                      )}
                    </div>
                    <div className="flex gap-1.5">
                      {[0, 1, 2, 3, 4].map((i) =>
                        dailySpot.state.board[i] !== undefined ? (
                          <PlayingCard
                            key={i}
                            card={dailySpot.state.board[i]}
                            size="board"
                            fourColor={fourColor}
                            noAnimate
                          />
                        ) : (
                          <PlayingCard key={i} emptySlot size="board" />
                        ),
                      )}
                    </div>
                    <div className="flex items-center gap-2.5">
                      <div className="flex gap-1.5">
                        <PlayingCard
                          card={dailySpot.state.players[dailySpot.heroSeat].holeCards![0]}
                          size="hero"
                          fourColor={fourColor}
                          noAnimate
                        />
                        <PlayingCard
                          card={dailySpot.state.players[dailySpot.heroSeat].holeCards![1]}
                          size="hero"
                          fourColor={fourColor}
                          noAnimate
                        />
                      </div>
                      <div className="text-xs text-white font-bold">
                        Hero ({dailySpot.heroSeat === dailySpot.state.buttonSeat ? 'BTN' : 'BB'})
                        <div className="text-slate-300 font-normal">{dailySpot.analysis.handLabel}</div>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {shuffledDailyCandidates.map((cand) => {
                      const revealed = dailyPicked !== null;
                      const isPicked = dailyPicked?.id === cand.id;
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          disabled={revealed}
                          onClick={() => handleDailyChoose(cand)}
                          className={`p-3 rounded-xl border text-left cursor-pointer disabled:cursor-default ${
                            !revealed
                              ? 'bg-[#13161c] hover:bg-white/8 border-white/12 hover:border-[#f5c430]/50'
                              : cand.isBest
                                ? 'bg-emerald-500/15 border-emerald-400/60'
                                : isPicked
                                  ? 'bg-rose-500/15 border-rose-400/60'
                                  : 'bg-[#13161c]/70 border-white/8 opacity-75'
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs font-bold text-white">
                            <span>{cand.label}</span>
                            {revealed && (
                              <span className="tabular-nums">
                                {cand.evBB >= 0 ? '+' : ''}
                                {cand.evBB.toFixed(2)}bb · {Math.round(cand.freq * 100)}%
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {dailyPicked && (
                    <button
                      type="button"
                      onClick={() => setDailyIdx((i) => i + 1)}
                      className="w-full py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-1 cursor-pointer"
                    >
                      {dailyIdx < 4 ? `Next Daily Spot (${dailyIdx + 2}/5)` : 'See Final Score'}{' '}
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {dailyBoard.length > 0 && (
              <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-3.5 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-[#f5c430]">
                  <Trophy className="w-3.5 h-3.5" /> Today&apos;s Global Daily Leaderboard
                </div>
                <div className="divide-y divide-white/6">
                  {dailyBoard.slice(0, 10).map((row, idx) => (
                    <div key={row.name} className="py-1.5 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span className="w-5 text-slate-400 font-bold">#{idx + 1}</span>
                        <span className="font-bold text-white">{row.name}</span>
                        <span>{row.emojis}</span>
                      </div>
                      <span className="font-black text-emerald-400 tabular-nums">
                        {row.scorePct}% (-{row.evLossBB.toFixed(1)}bb)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* MODE 2: FULL-HAND GTO DRILL (PREFLOP -> RIVER LIVE GRADING) */}
        {trainerMode === 'full_hand' && drillHand && (
          <div className="rounded-3xl bg-[#1c2029] border border-white/10 overflow-hidden">
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-[#171b23]">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-white flex items-center gap-1.5">
                  <Play className="w-4 h-4 text-[#f5c430]" /> Full-Hand GTO Drill
                </h2>
                <p className="text-xs text-slate-400">
                  Play every street Preflop → River vs GTO · Instant EV grading on each decision
                </p>
              </div>
              {onOpenInSpotLab && (
                <button
                  type="button"
                  onClick={() => {
                    const p = spotStateToLabPreset(drillHand, 0);
                    if (p) onOpenInSpotLab(p);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-400/35 text-xs font-bold text-sky-200 flex items-center gap-1 cursor-pointer"
                >
                  <FlaskConical className="w-3.5 h-3.5" /> Spot Lab
                </button>
              )}
            </div>

            <div className="felt-oval mx-3 sm:mx-4 my-3 rounded-3xl border border-white/12 p-4 flex flex-col items-center gap-3">
              <div className="flex items-center gap-2 flex-wrap justify-center">
                <span className="px-3 py-1 rounded-full bg-black/40 border border-[#f5c430]/35 text-xs font-black text-[#f5c430] tabular-nums">
                  Pot {formatPotChips(drillHand.pot, drillHand.bigBlind)}
                </span>
                <span className="px-2.5 py-1 rounded-full bg-black/35 text-xs font-bold uppercase text-emerald-300">
                  {drillHand.street}
                </span>
                <span className="px-2.5 py-1 rounded-full bg-black/35 text-xs font-semibold text-slate-200 tabular-nums">
                  Stack {formatPotChips(drillHand.players[0].stack, drillHand.bigBlind)}
                </span>
              </div>

              <div className="flex items-center justify-center gap-1.5 sm:gap-2">
                {[0, 1, 2, 3, 4].map((i) =>
                  drillHand.board[i] !== undefined ? (
                    <PlayingCard
                      key={i}
                      card={drillHand.board[i]}
                      size="board"
                      fourColor={fourColor}
                      noAnimate
                    />
                  ) : (
                    <PlayingCard key={i} emptySlot size="board" />
                  ),
                )}
              </div>

              <div className="flex items-center gap-3 pt-1">
                <div className="flex gap-1.5">
                  <PlayingCard
                    card={drillHand.players[0].holeCards![0]}
                    size="hero"
                    fourColor={fourColor}
                    noAnimate
                  />
                  <PlayingCard
                    card={drillHand.players[0].holeCards![1]}
                    size="hero"
                    fourColor={fourColor}
                    noAnimate
                  />
                </div>
                <div className="text-left">
                  <div className="text-xs font-bold text-[#f5c430]">
                    Hero ({drillHand.buttonSeat === 0 ? 'BTN · IP' : 'BB · OOP'})
                  </div>
                  {drillHand.result && (
                    <div className="text-xs font-bold text-emerald-300 mt-0.5">
                      {drillHand.result.summary}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Live Street-by-Street Grade Log */}
            {drillGrades.length > 0 && (
              <div className="px-4 pb-2 space-y-1">
                {drillGrades.map((g, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#13161c] border border-white/8 text-xs"
                  >
                    <span className="text-slate-300">
                      <strong className="uppercase text-slate-400 mr-1.5">{g.street}</strong>
                      You picked <strong className="text-white">{g.chosen}</strong>
                      {g.evLossBB > 0.05 && (
                        <span className="text-slate-400"> (Best: {g.best})</span>
                      )}
                    </span>
                    <span
                      className={`font-black tabular-nums ${
                        g.grade === 'Best' || g.grade === 'Good'
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {g.grade}
                      {g.evLossBB > 0.05 ? ` -${g.evLossBB.toFixed(1)}bb` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="p-4 pt-2">
              {drillHand.result ? (
                <button
                  type="button"
                  onClick={startNewFullHand}
                  className="w-full py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-1 cursor-pointer"
                >
                  Deal Next Full Hand <ChevronRight className="w-4 h-4" />
                </button>
              ) : drillBusy || !drillAnalysis ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin text-[#f5c430]" />
                  {drillHand.toAct === 1
                    ? 'GTO Villain acting...'
                    : 'Solving next street decision...'}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {shuffledFullHandCandidates.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => handleFullHandPick(cand)}
                      className="p-3 rounded-xl bg-[#13161c] hover:bg-white/8 border border-white/12 hover:border-[#f5c430]/55 text-left text-sm font-bold text-white cursor-pointer"
                    >
                      {cand.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* MODE 3: 6-MAX MULTIWAY DRILL */}
        {trainerMode === 'six_max' && sixSpot && (
          <div className="rounded-3xl bg-[#1c2029] border border-white/10 overflow-hidden">
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-[#171b23]">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-white flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-[#f5c430]" /> {sixSpot.title}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">{sixSpot.subtitle}</p>
              </div>
              <span className="px-2.5 py-0.5 rounded-full bg-purple-500/20 border border-purple-400/35 text-[10px] font-bold uppercase text-purple-200">
                6-Max
              </span>
            </div>

            <div className="felt-oval mx-3 sm:mx-4 my-3 rounded-3xl border border-white/12 p-4 flex flex-col items-center gap-3">
              {/* Active seats strip */}
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {sixSpot.state.players.map((p) => (
                  <span
                    key={p.seat}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      p.seat === 0
                        ? 'bg-[#f5c430] text-[#13161c]'
                        : p.folded
                          ? 'bg-black/30 text-slate-500 line-through'
                          : 'bg-black/45 text-slate-200 border border-white/12'
                    }`}
                  >
                    {p.position} {p.lastActionLabel ? `· ${p.lastActionLabel}` : ''}
                  </span>
                ))}
              </div>

              <div className="flex items-center justify-center gap-1.5 sm:gap-2">
                {[0, 1, 2, 3, 4].map((i) =>
                  sixSpot.state.board[i] !== undefined ? (
                    <PlayingCard
                      key={i}
                      card={sixSpot.state.board[i]}
                      size="board"
                      fourColor={fourColor}
                      noAnimate
                    />
                  ) : (
                    <PlayingCard key={i} emptySlot size="board" />
                  ),
                )}
              </div>

              <div className="flex items-center gap-3">
                <div className="flex gap-1.5">
                  <PlayingCard
                    card={sixSpot.state.players[0].holeCards![0]}
                    size="hero"
                    fourColor={fourColor}
                    noAnimate
                  />
                  <PlayingCard
                    card={sixSpot.state.players[0].holeCards![1]}
                    size="hero"
                    fourColor={fourColor}
                    noAnimate
                  />
                </div>
                <div className="text-left">
                  <div className="text-xs font-bold text-[#f5c430]">
                    Hero ({sixSpot.state.players[0].position})
                  </div>
                  <div className="text-xs text-slate-200">
                    Pot {formatPotChips(sixSpot.state.pot, sixSpot.state.bigBlind)}
                  </div>
                </div>
              </div>
            </div>

            <div className="p-4 pt-2 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {shuffledSixOptions.map((opt) => {
                  const revealed = sixPickedId !== null;
                  const isPicked = sixPickedId === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={revealed}
                      onClick={() => {
                        setSixPickedId(opt.id);
                        setSolved((s) => s + 1);
                        if (opt.isBest) {
                          setCorrect((c) => c + 1);
                          setStreak((st) => st + 1);
                        } else {
                          setStreak(0);
                        }
                      }}
                      className={`p-3 rounded-xl border text-left cursor-pointer disabled:cursor-default ${
                        !revealed
                          ? 'bg-[#13161c] hover:bg-white/8 border-white/12 hover:border-[#f5c430]/50'
                          : opt.isBest
                            ? 'bg-emerald-500/15 border-emerald-400/60'
                            : isPicked
                              ? 'bg-rose-500/15 border-rose-400/60'
                              : 'bg-[#13161c]/70 border-white/8 opacity-75'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-white">{opt.label}</span>
                        {revealed && (
                          <span className="text-xs font-black tabular-nums text-slate-200">
                            {opt.evBB >= 0 ? '+' : ''}
                            {opt.evBB.toFixed(2)} bb · {Math.round(opt.freq * 100)}%
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {sixPickedId && (
                <div className="rounded-2xl bg-[#13161c] border border-white/12 p-3.5 space-y-2.5 animate-sheet-up">
                  <p className="text-xs text-slate-200 leading-relaxed">{sixSpot.explanation}</p>
                  <button
                    type="button"
                    onClick={loadNextSixMax}
                    className="w-full py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-1 cursor-pointer"
                  >
                    Next 6-Max Spot <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
