import React, { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  Cpu,
  Flame,
  FlaskConical,
  Grid3X3,
  Loader2,
  Lock,
  Shuffle,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Card } from '../engine/cards';
import {
  cardToString,
  handClassOf,
  makeCard,
  parseCard,
  RANK_CHARS,
  SUIT_SYMBOLS,
} from '../engine/cards';
import type { CoachAnalysis } from '../engine/coach';
import { FIXED_ARCHETYPE_PROFILES } from '../engine/exploiter';
import type { OpponentProfile } from '../engine/exploiter';
import { roundChips } from '../engine/game';
import type { RunoutHeatmapResult } from '../engine/runouts';
import type {
  NodeLockConfig,
  NodeLockMode,
  RangeCellSolution,
  SubgameSolution,
} from '../engine/subgameCfr';
import type { HandState, Street } from '../engine/types';
import { engineClient } from '../worker/engineClient';
import { PlayingCard } from './PlayingCard';

interface SpotLabProps {
  fourColor: boolean;
  heroProfile: OpponentProfile;
}

type SlotTarget =
  | { kind: 'hero'; idx: 0 | 1 }
  | { kind: 'board'; idx: 0 | 1 | 2 | 3 | 4 };

type VillainChoice = 'gto' | 'nit' | 'station' | 'maniac' | 'self';
type SolverTab = 'hero' | 'range' | 'runouts';

const VILLAIN_OPTIONS: { id: VillainChoice; label: string; desc: string }[] = [
  { id: 'gto', label: 'GTO', desc: 'Nash baseline' },
  { id: 'nit', label: 'Tight Nit', desc: 'Over-folds, under-bluffs' },
  { id: 'station', label: 'Station', desc: 'Calls wide, rarely folds' },
  { id: 'maniac', label: 'Maniac', desc: 'Over-bluffs & over-bets' },
  { id: 'self', label: 'My Profile', desc: 'Exploit your own leaks' },
];

const ACTION_COLOR: Record<SubgameSolution['actionTypes'][number], string> = {
  fold: '#475569',
  passive: '#10b981',
  small: '#0ea5e9',
  big: '#f59e0b',
  all_in: '#f43f5e',
};

const RANK_ORDER = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]; // A down to 2

function gridHandClass(rowIdx: number, colIdx: number): string {
  const r1 = RANK_CHARS[RANK_ORDER[rowIdx]];
  const r2 = RANK_CHARS[RANK_ORDER[colIdx]];
  if (rowIdx === colIdx) return `${r1}${r2}`;
  if (rowIdx < colIdx) return `${r1}${r2}s`;
  return `${r2}${r1}o`;
}

function buildCustomHandState(opts: {
  heroCards: [Card, Card];
  board: Card[];
  heroIsBtn: boolean;
  effStackBB: number;
  potBB: number;
  facingBetBB: number;
}): HandState {
  const bb = 2;
  const startStack = opts.effStackBB * bb;
  const pot = Math.max(3, roundChips(opts.potBB * bb));
  const facing = roundChips(Math.min(opts.facingBetBB * bb, startStack));
  const street: Street =
    opts.board.length === 0
      ? 'preflop'
      : opts.board.length === 3
        ? 'flop'
        : opts.board.length === 4
          ? 'turn'
          : 'river';

  const heroSeat = 0;
  const buttonSeat = opts.heroIsBtn ? 0 : 1;
  const investedBase = roundChips(Math.min(startStack - facing, Math.max(0, (pot - facing) / 2)));
  const heroStack = roundChips(Math.max(0, startStack - investedBase));
  const oppStack = roundChips(Math.max(0, startStack - investedBase - facing));

  return {
    handNumber: 1,
    config: {
      format: 'cash',
      smallBlind: 1,
      bigBlind: bb,
      startingStack: startStack,
      autoTopUp: false,
      sngHandsPerLevel: 8,
    },
    smallBlind: 1,
    bigBlind: bb,
    buttonSeat,
    street,
    deck: [],
    board: opts.board,
    pot: roundChips(pot),
    currentBet: facing,
    lastRaiseSize: Math.max(bb, facing),
    toAct: heroSeat,
    players: [
      {
        seat: 0,
        name: 'Hero',
        stack: heroStack,
        holeCards: opts.heroCards,
        streetBet: 0,
        handBet: investedBase,
        folded: false,
        allIn: heroStack <= 0,
        hasActed: false,
        canRaise: true,
        lastActionLabel: null,
      },
      {
        seat: 1,
        name: 'Villain',
        stack: oppStack,
        holeCards: null,
        streetBet: facing,
        handBet: roundChips(investedBase + facing),
        folded: false,
        allIn: oppStack <= 0,
        hasActed: facing > 0,
        canRaise: true,
        lastActionLabel: facing > 0 ? `Bet ${opts.facingBetBB} bb` : null,
      },
    ],
    actions:
      facing > 0
        ? [
            {
              id: 1,
              street: street as Exclude<Street, 'showdown'>,
              seat: 1,
              type: 'bet',
              added: facing,
              streetTotal: facing,
              potAfter: pot,
              stackAfter: oppStack,
              timestamp: Date.now(),
            },
          ]
        : [],
    result: null,
    startingStacks: [startStack, startStack],
  };
}

function runoutCellStyle(deltaPct: number): string {
  if (deltaPct >= 10) return 'bg-emerald-500/80 border-emerald-300/60 text-white';
  if (deltaPct >= 4) return 'bg-emerald-500/45 border-emerald-400/40 text-emerald-100';
  if (deltaPct >= 1.5) return 'bg-emerald-500/20 border-emerald-400/25 text-emerald-200';
  if (deltaPct <= -10) return 'bg-rose-500/80 border-rose-300/60 text-white';
  if (deltaPct <= -4) return 'bg-rose-500/45 border-rose-400/40 text-rose-100';
  if (deltaPct <= -1.5) return 'bg-rose-500/20 border-rose-400/25 text-rose-200';
  return 'bg-white/6 border-white/10 text-slate-300';
}

export const SpotLab: React.FC<SpotLabProps> = ({ fourColor, heroProfile }) => {
  const [heroCards, setHeroCards] = useState<[Card | null, Card | null]>([
    parseCard('As'),
    parseCard('Kh'),
  ]);
  const [boardCards, setBoardCards] = useState<(Card | null)[]>([
    parseCard('Kd'),
    parseCard('9h'),
    parseCard('4h'),
    null,
    null,
  ]);
  const [activeSlot, setActiveSlot] = useState<SlotTarget | null>(null);

  const [heroIsBtn, setHeroIsBtn] = useState(true);
  const [effStackBB, setEffStackBB] = useState<25 | 50 | 100 | 200>(100);
  const [potBB, setPotBB] = useState<number>(6);
  const [facingBetBB, setFacingBetBB] = useState<number>(0);
  const [villainType, setVillainType] = useState<VillainChoice>('station');

  // Solver View Tabs & Node-Locking State
  const [solverTab, setSolverTab] = useState<SolverTab>('hero');
  const [nodeLockMode, setNodeLockMode] = useState<NodeLockMode>('nash');
  const [lockFoldPct, setLockFoldPct] = useState<number>(65);
  const [lockBluffPct, setLockBluffPct] = useState<number>(50);
  const [inspectedHandClass, setInspectedHandClass] = useState<string | null>(null);

  const [gtoResult, setGtoResult] = useState<CoachAnalysis | null>(null);
  const [expResult, setExpResult] = useState<CoachAnalysis | null>(null);
  const [solving, setSolving] = useState(false);

  const [subgameResult, setSubgameResult] = useState<SubgameSolution | null>(null);
  const [subgameSolving, setSubgameSolving] = useState(false);

  const [heatmapResult, setHeatmapResult] = useState<RunoutHeatmapResult | null>(null);
  const [heatmapSolving, setHeatmapSolving] = useState(false);

  const usedCards = useMemo(() => {
    const set = new Set<Card>();
    heroCards.forEach((c) => c !== null && set.add(c));
    boardCards.forEach((c) => c !== null && set.add(c));
    return set;
  }, [heroCards, boardCards]);

  const compactBoard = useMemo(
    () => boardCards.filter((c): c is Card => c !== null),
    [boardCards],
  );

  const validBoardCount =
    compactBoard.length === 0 ||
    compactBoard.length === 3 ||
    compactBoard.length === 4 ||
    compactBoard.length === 5;
  const canSolve = heroCards[0] !== null && heroCards[1] !== null && validBoardCount;
  const isPostflop = compactBoard.length >= 3 && validBoardCount;
  const canRunout = (compactBoard.length === 3 || compactBoard.length === 4) && canSolve;

  // Auto-fallback tab if board no longer supports range/runouts
  useEffect(() => {
    if (solverTab === 'range' && !isPostflop) setSolverTab('hero');
    if (solverTab === 'runouts' && !canRunout) setSolverTab('hero');
  }, [solverTab, isPostflop, canRunout]);

  // 1. Hero Hand Deep-CFR + Exploitative Solver
  useEffect(() => {
    if (!canSolve || heroCards[0] === null || heroCards[1] === null) {
      setGtoResult(null);
      setExpResult(null);
      return;
    }

    let cancelled = false;
    setSolving(true);
    const state = buildCustomHandState({
      heroCards: [heroCards[0], heroCards[1]],
      board: compactBoard,
      heroIsBtn,
      effStackBB,
      potBB,
      facingBetBB,
    });

    const targetProfile =
      villainType === 'self'
        ? heroProfile
        : FIXED_ARCHETYPE_PROFILES[villainType];

    Promise.all([
      engineClient.analyzeSpot(state, 0, { iterations: 25000, mode: 'gto' }),
      villainType === 'gto'
        ? Promise.resolve(null)
        : engineClient.analyzeSpot(state, 0, {
            iterations: 25000,
            mode: 'exploitative',
            villainProfile: targetProfile,
          }),
    ])
      .then(([gto, exp]) => {
        if (!cancelled) {
          setGtoResult(gto);
          setExpResult(exp);
          setSolving(false);
        }
      })
      .catch(() => {
        if (!cancelled) setSolving(false);
      });

    return () => {
      cancelled = true;
    };
  }, [canSolve, heroCards, compactBoard, heroIsBtn, effStackBB, potBB, facingBetBB, villainType, heroProfile]);

  // 2. Real-Time Postflop 13x13 CFR+ Subgame Solver (with True Node-Locking)
  useEffect(() => {
    if (solverTab !== 'range' || !canSolve || !isPostflop || heroCards[0] === null || heroCards[1] === null) {
      return;
    }
    let cancelled = false;
    setSubgameSolving(true);

    const nodeLock: NodeLockConfig =
      nodeLockMode === 'villain_fold'
        ? { mode: 'villain_fold', targetFoldPct: lockFoldPct / 100 }
        : nodeLockMode === 'villain_bluff'
          ? { mode: 'villain_bluff', targetBluffPct: lockBluffPct / 100 }
          : { mode: 'nash' };

    engineClient
      .solveSubgame({
        heroCards: [heroCards[0], heroCards[1]],
        board: compactBoard,
        heroIsBtn,
        effStackBB,
        potBB,
        facingBetBB,
        nodeLock,
        iterations: 160,
      })
      .then((res) => {
        if (!cancelled) {
          setSubgameResult(res);
          setSubgameSolving(false);
        }
      })
      .catch(() => {
        if (!cancelled) setSubgameSolving(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    solverTab,
    canSolve,
    isPostflop,
    heroCards,
    compactBoard,
    heroIsBtn,
    effStackBB,
    potBB,
    facingBetBB,
    nodeLockMode,
    lockFoldPct,
    lockBluffPct,
  ]);

  // 3. 52-Card Runout Heatmap Solver (Turn from Flop, River from Turn)
  useEffect(() => {
    if (solverTab !== 'runouts' || !canRunout || heroCards[0] === null || heroCards[1] === null) {
      return;
    }
    let cancelled = false;
    setHeatmapSolving(true);

    const state = buildCustomHandState({
      heroCards: [heroCards[0], heroCards[1]],
      board: compactBoard,
      heroIsBtn,
      effStackBB,
      potBB,
      facingBetBB,
    });

    engineClient
      .getRunoutHeatmap(state, 0)
      .then((res) => {
        if (!cancelled) {
          setHeatmapResult(res);
          setHeatmapSolving(false);
        }
      })
      .catch(() => {
        if (!cancelled) setHeatmapSolving(false);
      });

    return () => {
      cancelled = true;
    };
  }, [solverTab, canRunout, heroCards, compactBoard, heroIsBtn, effStackBB, potBB, facingBetBB]);

  const assignCard = (card: Card) => {
    if (!activeSlot || usedCards.has(card)) return;
    if (activeSlot.kind === 'hero') {
      setHeroCards((prev) => {
        const next: [Card | null, Card | null] = [...prev];
        next[activeSlot.idx] = card;
        return next;
      });
      setActiveSlot(activeSlot.idx === 0 ? { kind: 'hero', idx: 1 } : null);
    } else {
      setBoardCards((prev) => {
        const next = [...prev];
        next[activeSlot.idx] = card;
        return next;
      });
      if (activeSlot.idx < 4) {
        setActiveSlot({ kind: 'board', idx: (activeSlot.idx + 1) as 0 | 1 | 2 | 3 | 4 });
      } else {
        setActiveSlot(null);
      }
    }
  };

  const dealRunoutCard = (card: Card) => {
    if (usedCards.has(card)) return;
    setBoardCards((prev) => {
      const next = [...prev];
      const emptyIdx = next.findIndex((c) => c === null);
      if (emptyIdx === 3 || emptyIdx === 4) {
        next[emptyIdx] = card;
      }
      return next;
    });
  };

  const clearBoard = () => {
    setBoardCards([null, null, null, null, null]);
    setActiveSlot(null);
  };

  const randomizeSpot = () => {
    const deck = Array.from({ length: 52 }, (_, i) => i).sort(() => Math.random() - 0.5);
    setHeroCards([deck[0], deck[1]]);
    const streets = [0, 3, 4, 5];
    const bLen = streets[Math.floor(Math.random() * streets.length)];
    const nb: (Card | null)[] = [null, null, null, null, null];
    for (let i = 0; i < bLen; i++) nb[i] = deck[2 + i];
    setBoardCards(nb);
    setPotBB(bLen === 0 ? 3 : [6, 12, 22][Math.floor(Math.random() * 3)]);
    setFacingBetBB(bLen === 0 ? 1 : [0, 4, 8][Math.floor(Math.random() * 3)]);
    setActiveSlot(null);
  };

  const activeAnalysis = expResult ?? gtoResult;
  const heroHandClass =
    heroCards[0] !== null && heroCards[1] !== null
      ? handClassOf(heroCards[0], heroCards[1])
      : null;

  const inspectedCell: RangeCellSolution | null = useMemo(() => {
    if (!subgameResult) return null;
    const key = inspectedHandClass ?? heroHandClass;
    if (!key) return null;
    return subgameResult.matrix[key] ?? null;
  }, [subgameResult, inspectedHandClass, heroHandClass]);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-2.5 sm:px-4 py-3">
      <div className="max-w-6xl mx-auto space-y-3 pb-20 sm:pb-8">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-[#f5c430]" />
            <h1 className="text-sm sm:text-base font-black text-white">
              Freeform Spot Solver & CFR+ Lab
            </h1>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={randomizeSpot}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5 text-[#f5c430]" /> Random
            </button>
            <button
              type="button"
              onClick={clearBoard}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-300 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear Board
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.25fr] gap-3 items-start">
          {/* Left: Spot Builder */}
          <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-3.5 space-y-3.5">
            {/* Hero & Board Card Slots */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                  Hero Hand
                </div>
                <div className="flex items-center gap-1.5">
                  {([0, 1] as const).map((i) => {
                    const selected = activeSlot?.kind === 'hero' && activeSlot.idx === i;
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => {
                          if (heroCards[i] !== null && selected) {
                            setHeroCards((prev) => {
                              const n: [Card | null, Card | null] = [...prev];
                              n[i] = null;
                              return n;
                            });
                          } else {
                            setActiveSlot({ kind: 'hero', idx: i });
                          }
                        }}
                        className={`rounded-xl p-0.5 transition-all cursor-pointer ${
                          selected ? 'ring-2 ring-[#f5c430]' : 'hover:ring-1 hover:ring-white/30'
                        }`}
                      >
                        {heroCards[i] !== null ? (
                          <PlayingCard
                            card={heroCards[i]!}
                            size="board"
                            fourColor={fourColor}
                            noAnimate
                          />
                        ) : (
                          <PlayingCard emptySlot size="board" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                  Board (0, 3, 4, or 5 cards)
                </div>
                <div className="flex items-center gap-1">
                  {([0, 1, 2, 3, 4] as const).map((i) => {
                    const selected = activeSlot?.kind === 'board' && activeSlot.idx === i;
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => {
                          if (boardCards[i] !== null && selected) {
                            setBoardCards((prev) => {
                              const n = [...prev];
                              n[i] = null;
                              return n;
                            });
                          } else {
                            setActiveSlot({ kind: 'board', idx: i });
                          }
                        }}
                        className={`rounded-lg p-0.5 transition-all cursor-pointer ${
                          selected ? 'ring-2 ring-[#f5c430]' : 'hover:ring-1 hover:ring-white/30'
                        }`}
                      >
                        {boardCards[i] !== null ? (
                          <PlayingCard
                            card={boardCards[i]!}
                            size="sm"
                            fourColor={fourColor}
                            noAnimate
                          />
                        ) : (
                          <PlayingCard emptySlot size="sm" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {!validBoardCount && (
              <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-1.5">
                Pick 0 (Preflop), 3 (Flop), 4 (Turn), or 5 (River) board cards to solve.
              </div>
            )}

            {/* Inline 52-card Picker when any slot is tapped */}
            {activeSlot && (
              <div className="rounded-xl bg-[#13161c] border border-[#f5c430]/40 p-2 space-y-1.5 animate-sheet-up">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-[#f5c430]">
                    Select card for{' '}
                    {activeSlot.kind === 'hero'
                      ? `Hero #${activeSlot.idx + 1}`
                      : `Board #${activeSlot.idx + 1}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveSlot(null)}
                    className="text-slate-400 hover:text-white font-semibold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
                <div className="space-y-1">
                  {[3, 2, 1, 0].map((suit) => {
                    const color = fourColor
                      ? suit === 0
                        ? 'text-emerald-400'
                        : suit === 1
                          ? 'text-blue-400'
                          : suit === 2
                            ? 'text-rose-400'
                            : 'text-slate-200'
                      : suit === 1 || suit === 2
                        ? 'text-rose-400'
                        : 'text-slate-200';
                    return (
                      <div key={suit} className="grid grid-cols-13 gap-0.5">
                        {Array.from({ length: 13 }, (_, idx) => 12 - idx).map((rank) => {
                          const c = makeCard(rank, suit);
                          const used = usedCards.has(c);
                          return (
                            <button
                              key={c}
                              type="button"
                              disabled={used}
                              onClick={() => assignCard(c)}
                              className={`py-1 rounded text-[10px] sm:text-xs font-black transition-colors cursor-pointer ${
                                used
                                  ? 'bg-white/4 text-slate-600 cursor-not-allowed'
                                  : `bg-white/10 hover:bg-[#f5c430] hover:text-[#13161c] ${color}`
                              }`}
                            >
                              {RANK_CHARS[rank]}
                              <span className="text-[8px]">{SUIT_SYMBOLS[suit]}</span>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Geometry Controls */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <div className="text-[10px] font-bold uppercase text-slate-400 mb-1">Position</div>
                <div className="flex bg-[#13161c] p-1 rounded-xl border border-white/10">
                  <button
                    type="button"
                    onClick={() => setHeroIsBtn(true)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                      heroIsBtn ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
                    }`}
                  >
                    BTN (IP)
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeroIsBtn(false)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                      !heroIsBtn ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
                    }`}
                  >
                    BB (OOP)
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[10px] font-bold uppercase text-slate-400 mb-1">
                  Effective Stack
                </div>
                <div className="grid grid-cols-4 gap-1 bg-[#13161c] p-1 rounded-xl border border-white/10">
                  {([25, 50, 100, 200] as const).map((bb) => (
                    <button
                      key={bb}
                      type="button"
                      onClick={() => setEffStackBB(bb)}
                      className={`py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                        effStackBB === bb ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
                      }`}
                    >
                      {bb}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[10px] font-bold uppercase text-slate-400 mb-1">
                  <span>Pot Size</span>
                  <span className="text-[#f5c430] tabular-nums">{potBB} bb</span>
                </div>
                <input
                  type="range"
                  className="bet-slider w-full"
                  min={2}
                  max={Math.min(120, effStackBB * 1.5)}
                  step={1}
                  value={potBB}
                  onChange={(e) => setPotBB(Number(e.target.value))}
                />
              </div>

              <div>
                <div className="flex justify-between text-[10px] font-bold uppercase text-slate-400 mb-1">
                  <span>Facing Bet</span>
                  <span className="text-rose-300 tabular-nums">
                    {facingBetBB === 0 ? 'Checked' : `${facingBetBB} bb`}
                  </span>
                </div>
                <input
                  type="range"
                  className="bet-slider w-full"
                  min={0}
                  max={Math.min(80, effStackBB)}
                  step={1}
                  value={facingBetBB}
                  onChange={(e) => setFacingBetBB(Number(e.target.value))}
                />
              </div>
            </div>

            {/* Target Villain Profile Selector (for Hero Hand Deep-CFR mode) */}
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Villain Tendency (Deep-CFR Exploit)
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                {VILLAIN_OPTIONS.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setVillainType(v.id)}
                    className={`p-2 rounded-xl border text-left transition-colors cursor-pointer ${
                      villainType === v.id
                        ? 'bg-sky-500/15 border-sky-400 text-white'
                        : 'bg-[#13161c] border-white/10 text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    <div className="text-xs font-bold">{v.label}</div>
                    <div className="text-[9px] text-slate-400 leading-tight mt-0.5">{v.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right: 3-Mode Solver Output Panel */}
          <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-3.5 space-y-3">
            {/* Solver View Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-[#13161c] p-1 rounded-xl border border-white/10">
                <button
                  type="button"
                  onClick={() => setSolverTab('hero')}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    solverTab === 'hero'
                      ? 'bg-[#f5c430] text-[#13161c]'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Brain className="w-3.5 h-3.5" /> Hero Hand
                </button>
                <button
                  type="button"
                  disabled={!isPostflop}
                  onClick={() => setSolverTab('range')}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    solverTab === 'range'
                      ? 'bg-[#f5c430] text-[#13161c]'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  title={!isPostflop ? 'Deal a flop, turn, or river to run the 13x13 CFR+ solver' : ''}
                >
                  <Grid3X3 className="w-3.5 h-3.5" /> 13×13 CFR+
                </button>
                <button
                  type="button"
                  disabled={!canRunout}
                  onClick={() => setSolverTab('runouts')}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    solverTab === 'runouts'
                      ? 'bg-[#f5c430] text-[#13161c]'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  title={!canRunout ? 'Available on Flop (Turn map) or Turn (River map)' : ''}
                >
                  <Flame className="w-3.5 h-3.5" /> Runouts
                </button>
              </div>

              {solverTab === 'hero' && activeAnalysis && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/8 text-[10px] font-bold text-sky-300">
                  <Cpu className="w-3 h-3" />
                  {activeAnalysis.engineSource === 'neural'
                    ? `Deep-CFR ${activeAnalysis.modelTag}`
                    : 'MC Engine'}
                </span>
              )}
              {solverTab === 'range' && subgameResult && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-bold text-emerald-300 tabular-nums">
                  <Cpu className="w-3 h-3" />
                  CFR+ · {subgameResult.iterations} iters · {subgameResult.solveMs}ms
                </span>
              )}
            </div>

            {/* TAB 1: HERO HAND (Deep-CFR + Exploitative) */}
            {solverTab === 'hero' && (
              <>
                {solving ? (
                  <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
                    <Loader2 className="w-6 h-6 animate-spin text-[#f5c430]" />
                    <span className="text-xs">
                      Evaluating Deep-CFR neural policy & range equity...
                    </span>
                  </div>
                ) : !activeAnalysis ? (
                  <div className="py-16 text-center text-xs text-slate-400">
                    Select 2 Hero cards and 0, 3, 4, or 5 board cards to run the solver.
                  </div>
                ) : (
                  <>
                    <div className="rounded-xl bg-sky-500/10 border border-sky-400/30 p-3">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-sky-300 mb-1">
                        <Sparkles className="w-3.5 h-3.5" />
                        Best{' '}
                        {villainType === 'gto' ? 'GTO' : `Exploit vs ${villainType.toUpperCase()}`}:{' '}
                        {activeAnalysis.recommended.label}
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">
                        {activeAnalysis.summary}
                      </p>
                    </div>

                    {/* Metrics */}
                    <div className="grid grid-cols-4 gap-1.5">
                      <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                        <div className="text-[10px] text-slate-400 font-semibold">Equity</div>
                        <div className="text-sm font-black text-emerald-400 tabular-nums">
                          {activeAnalysis.equityPct.toFixed(1)}%
                        </div>
                        <div className="text-[9px] text-slate-500 tabular-nums">
                          {activeAnalysis.equityExact
                            ? `Exact · ${activeAnalysis.equitySamples.toLocaleString()}`
                            : `${(activeAnalysis.equitySamples / 1000).toFixed(0)}k hands`}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                        <div className="text-[10px] text-slate-400 font-semibold">Pot Odds</div>
                        <div className="text-sm font-black text-amber-300 tabular-nums">
                          {activeAnalysis.potOddsPct > 0
                            ? `${activeAnalysis.potOddsPct.toFixed(0)}%`
                            : '—'}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                        <div className="text-[10px] text-slate-400 font-semibold">MDF</div>
                        <div className="text-sm font-black text-sky-300 tabular-nums">
                          {activeAnalysis.potOddsPct > 0 ? `${activeAnalysis.mdfPct}%` : '—'}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                        <div className="text-[10px] text-slate-400 font-semibold">SPR</div>
                        <div className="text-sm font-black text-white tabular-nums">
                          {activeAnalysis.spr}
                        </div>
                      </div>
                    </div>

                    {/* Actions breakdown */}
                    <div className="space-y-1.5">
                      {activeAnalysis.candidates.map((c) => {
                        const pct = Math.round(c.freq * 100);
                        const gtoPct =
                          c.gtoFreq !== undefined ? Math.round(c.gtoFreq * 100) : null;
                        const delta =
                          gtoPct !== null && villainType !== 'gto' ? pct - gtoPct : null;
                        return (
                          <div
                            key={c.id}
                            className={`rounded-xl p-2.5 border ${
                              c.isBest
                                ? 'bg-[#f5c430]/10 border-[#f5c430]/45'
                                : 'bg-[#13161c] border-white/8'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <span className="text-xs font-bold text-white flex items-center gap-1">
                                {c.isBest && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[#f5c430]" />
                                )}
                                {c.label}
                              </span>
                              <div className="flex items-center gap-2 text-xs tabular-nums">
                                <span
                                  className={`font-black ${
                                    c.evBB >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {c.evBB >= 0 ? '+' : ''}
                                  {c.evBB.toFixed(2)} bb
                                </span>
                                <span className="font-bold text-white w-9 text-right">{pct}%</span>
                                {delta !== null && Math.abs(delta) >= 2 && (
                                  <span
                                    className={`text-[10px] font-bold px-1 rounded ${
                                      delta > 0
                                        ? 'bg-emerald-500/20 text-emerald-300'
                                        : 'bg-rose-500/20 text-rose-300'
                                    }`}
                                  >
                                    {delta > 0 ? `+${delta}%` : `${delta}%`} vs GTO
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                              <div
                                className={`h-full ${c.isBest ? 'bg-[#f5c430]' : 'bg-sky-400/75'}`}
                                style={{ width: `${Math.max(2, pct)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}

            {/* TAB 2: POSTFLOP 13x13 CFR+ RANGE & TRUE NODE-LOCKING */}
            {solverTab === 'range' && (
              <div className="space-y-3">
                {/* Node-Locking Controls */}
                <div className="rounded-xl bg-[#13161c] border border-white/10 p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-bold text-[#f5c430]">
                      <Lock className="w-3.5 h-3.5" /> True Node-Locking (CFR+ Best Response)
                    </span>
                    <div className="flex items-center gap-1">
                      {(
                        [
                          { id: 'nash', label: 'Nash GTO' },
                          { id: 'villain_fold', label: 'Lock Vil Fold%' },
                          { id: 'villain_bluff', label: 'Lock Vil Bluff%' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setNodeLockMode(m.id)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer ${
                            nodeLockMode === m.id
                              ? 'bg-sky-500/25 border border-sky-400/50 text-sky-200'
                              : 'bg-white/6 text-slate-300 hover:text-white'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {nodeLockMode === 'villain_fold' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-300">
                          Villain Folds vs Bets/Raises:{' '}
                          <strong className="text-white tabular-nums">{lockFoldPct}%</strong>
                        </span>
                        <div className="flex gap-1">
                          {[
                            { label: 'Station 15%', val: 15 },
                            { label: 'MDF 40%', val: 40 },
                            { label: 'Over-Fold 70%', val: 70 },
                          ].map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => setLockFoldPct(p.val)}
                              className="px-1.5 py-0.5 rounded bg-white/8 hover:bg-white/15 text-[10px] font-bold text-slate-200 cursor-pointer"
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="range"
                        className="bet-slider w-full"
                        min={5}
                        max={90}
                        step={5}
                        value={lockFoldPct}
                        onChange={(e) => setLockFoldPct(Number(e.target.value))}
                      />
                    </div>
                  )}

                  {nodeLockMode === 'villain_bluff' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-300">
                          Villain Bluff Density:{' '}
                          <strong className="text-white tabular-nums">{lockBluffPct}%</strong>
                        </span>
                        <div className="flex gap-1">
                          {[
                            { label: 'Under-Bluffs 10%', val: 10 },
                            { label: 'Balanced 35%', val: 35 },
                            { label: 'Maniac 70%', val: 70 },
                          ].map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => setLockBluffPct(p.val)}
                              className="px-1.5 py-0.5 rounded bg-white/8 hover:bg-white/15 text-[10px] font-bold text-slate-200 cursor-pointer"
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="range"
                        className="bet-slider w-full"
                        min={0}
                        max={85}
                        step={5}
                        value={lockBluffPct}
                        onChange={(e) => setLockBluffPct(Number(e.target.value))}
                      />
                    </div>
                  )}
                </div>

                {subgameSolving || !subgameResult ? (
                  <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
                    <Loader2 className="w-6 h-6 animate-spin text-[#f5c430]" />
                    <span className="text-xs">Running Discounted CFR+ across 169 hand classes...</span>
                  </div>
                ) : (
                  <>
                    {/* Range vs Range Advantage Header */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-xl bg-[#13161c] border border-white/8 p-2">
                        <div className="flex justify-between text-[10px] font-bold text-slate-400 mb-1">
                          <span>Range Equity</span>
                          <span className="text-emerald-300 tabular-nums">
                            Hero {subgameResult.heroRangeEquityPct}% vs {subgameResult.villainRangeEquityPct}%
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-rose-500/45 overflow-hidden">
                          <div
                            className="h-full bg-emerald-400"
                            style={{ width: `${subgameResult.heroRangeEquityPct}%` }}
                          />
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#13161c] border border-white/8 p-2">
                        <div className="flex justify-between text-[10px] font-bold text-slate-400 mb-1">
                          <span>Nut Share (2P+)</span>
                          <span className="text-amber-300 tabular-nums">
                            Hero {subgameResult.heroNutSharePct}% vs {subgameResult.villainNutSharePct}%
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-amber-400"
                            style={{
                              width: `${Math.min(
                                100,
                                (subgameResult.heroNutSharePct /
                                  Math.max(
                                    1,
                                    subgameResult.heroNutSharePct +
                                      subgameResult.villainNutSharePct,
                                  )) *
                                  100,
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Aggregate Strategy Bar & Legend */}
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold">
                        {subgameResult.actionLabels.map((lbl, idx) => (
                          <span key={lbl} className="inline-flex items-center gap-1 text-slate-200 tabular-nums">
                            <span
                              className="w-2.5 h-2.5 rounded-sm inline-block"
                              style={{ background: ACTION_COLOR[subgameResult.actionTypes[idx]] }}
                            />
                            {lbl}: {Math.round(subgameResult.aggregateFreqs[idx] * 100)}%
                          </span>
                        ))}
                      </div>
                      <div className="h-2.5 rounded-full overflow-hidden flex bg-white/10">
                        {subgameResult.aggregateFreqs.map((f, idx) =>
                          f > 0.005 ? (
                            <div
                              key={idx}
                              style={{
                                width: `${f * 100}%`,
                                background: ACTION_COLOR[subgameResult.actionTypes[idx]],
                              }}
                              title={`${subgameResult.actionLabels[idx]}: ${(f * 100).toFixed(1)}%`}
                            />
                          ) : null,
                        )}
                      </div>
                    </div>

                    {/* Full 13x13 Postflop CFR+ Matrix */}
                    <div className="grid grid-cols-13 gap-[2px] bg-[#13161c] p-1.5 rounded-xl border border-white/10 select-none">
                      {RANK_ORDER.map((_, rIdx) =>
                        RANK_ORDER.map((__, cIdx) => {
                          const hc = gridHandClass(rIdx, cIdx);
                          const cell = subgameResult.matrix[hc];
                          const isHero = hc === heroHandClass;
                          const isSelected = hc === (inspectedHandClass ?? heroHandClass);
                          const inRange = cell && cell.weight > 0.05;
                          return (
                            <button
                              key={hc}
                              type="button"
                              onClick={() => setInspectedHandClass(hc)}
                              className={`relative aspect-square rounded-[3px] overflow-hidden flex items-center justify-center cursor-pointer transition-transform ${
                                isHero
                                  ? 'ring-2 ring-[#f5c430] z-10 scale-105'
                                  : isSelected
                                    ? 'ring-1 ring-white z-10'
                                    : ''
                              } ${inRange ? 'opacity-100' : 'opacity-25'}`}
                              title={
                                cell
                                  ? `${hc} (${cell.bucket}) · Eq ${cell.equityPct}% · EV ${cell.evBB >= 0 ? '+' : ''}${cell.evBB}bb`
                                  : `${hc} (blocked / out of range)`
                              }
                            >
                              {cell ? (
                                <div className="absolute inset-0 flex">
                                  {cell.probs.map((p, idx) =>
                                    p > 0.01 ? (
                                      <div
                                        key={idx}
                                        style={{
                                          width: `${p * 100}%`,
                                          background: ACTION_COLOR[subgameResult.actionTypes[idx]],
                                        }}
                                      />
                                    ) : null,
                                  )}
                                </div>
                              ) : (
                                <div className="absolute inset-0 bg-white/5" />
                              )}
                              <span className="relative z-10 text-[8px] sm:text-[9px] font-black text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)] leading-none">
                                {hc}
                              </span>
                            </button>
                          );
                        }),
                      )}
                    </div>

                    {/* Inspected Hand Class Details */}
                    {inspectedCell && (
                      <div className="rounded-xl bg-[#13161c] border border-[#f5c430]/35 p-2.5 space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-black text-white">
                            {inspectedCell.handClass}
                            {inspectedCell.handClass === heroHandClass && (
                              <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-[#f5c430]/20 text-[#f5c430]">
                                Hero
                              </span>
                            )}{' '}
                            <span className="text-[11px] font-semibold text-slate-400">
                              · {inspectedCell.bucket}
                            </span>
                          </span>
                          <span className="text-[11px] font-bold text-emerald-300 tabular-nums">
                            Eq {inspectedCell.equityPct}% · EV{' '}
                            {inspectedCell.evBB >= 0 ? '+' : ''}
                            {inspectedCell.evBB.toFixed(2)} bb
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {subgameResult.actionLabels.map((lbl, idx) => {
                            const pct = Math.round(inspectedCell.probs[idx] * 100);
                            if (pct <= 0) return null;
                            return (
                              <span
                                key={lbl}
                                className="px-2 py-0.5 rounded-md text-[10px] font-bold text-white tabular-nums"
                                style={{
                                  background: `${ACTION_COLOR[subgameResult.actionTypes[idx]]}40`,
                                  border: `1px solid ${ACTION_COLOR[subgameResult.actionTypes[idx]]}`,
                                }}
                              >
                                {lbl}: {pct}%
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Hand-Bucket Breakdown */}
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Strategy by Hand Strength Bucket
                      </div>
                      {subgameResult.buckets.map((b) => (
                        <div
                          key={b.bucket}
                          className="rounded-lg bg-[#13161c] border border-white/8 px-2.5 py-1.5 space-y-1"
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-bold text-slate-200">{b.bucket}</span>
                            <span className="text-slate-400 tabular-nums">
                              {b.rangeSharePct}% of range · Avg EV{' '}
                              <strong className="text-slate-200">
                                {b.avgEvBB >= 0 ? '+' : ''}
                                {b.avgEvBB.toFixed(1)}bb
                              </strong>
                            </span>
                          </div>
                          <div className="h-2 rounded-full overflow-hidden flex bg-white/10">
                            {b.actionFreqs.map((f, idx) =>
                              f > 0.01 ? (
                                <div
                                  key={idx}
                                  style={{
                                    width: `${f * 100}%`,
                                    background: ACTION_COLOR[subgameResult.actionTypes[idx]],
                                  }}
                                  title={`${subgameResult.actionLabels[idx]}: ${Math.round(f * 100)}%`}
                                />
                              ) : null,
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 3: 52-CARD RUNOUT HEATMAP */}
            {solverTab === 'runouts' && (
              <div className="space-y-3">
                {heatmapSolving || !heatmapResult ? (
                  <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
                    <Loader2 className="w-6 h-6 animate-spin text-[#f5c430]" />
                    <span className="text-xs">
                      Computing {compactBoard.length === 3 ? 'Turn' : 'exact River'} equity across all 52 cards...
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-300">
                        Next{' '}
                        <strong className="text-white uppercase">{heatmapResult.street}</strong>{' '}
                        equity shift vs current{' '}
                        <strong className="text-[#f5c430] tabular-nums">
                          {heatmapResult.baseEquityPct}%
                        </strong>
                      </span>
                      <span className="text-[10px] text-slate-400">
                        Tap any card to deal it onto the board
                      </span>
                    </div>

                    {/* Best 5 / Worst 5 Summary Pills */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/25 p-2">
                        <div className="text-[10px] font-bold uppercase text-emerald-300 mb-1">
                          Best Runouts for Hero
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {heatmapResult.bestCards.map((c) => (
                            <button
                              key={c.card}
                              type="button"
                              onClick={() => dealRunoutCard(c.card)}
                              className="px-1.5 py-0.5 rounded bg-emerald-500/25 hover:bg-emerald-500/40 text-[11px] font-black text-emerald-100 tabular-nums cursor-pointer"
                            >
                              {cardToString(c.card)} +{c.deltaPct.toFixed(0)}%
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="rounded-xl bg-rose-500/10 border border-rose-400/25 p-2">
                        <div className="text-[10px] font-bold uppercase text-rose-300 mb-1">
                          Worst Runouts for Hero
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {heatmapResult.worstCards.map((c) => (
                            <button
                              key={c.card}
                              type="button"
                              onClick={() => dealRunoutCard(c.card)}
                              className="px-1.5 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40 text-[11px] font-black text-rose-100 tabular-nums cursor-pointer"
                            >
                              {cardToString(c.card)} {c.deltaPct.toFixed(0)}%
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* 4x13 Suit × Rank Equity Heatmap */}
                    <div className="space-y-1 bg-[#13161c] p-2 rounded-xl border border-white/10">
                      {[3, 2, 1, 0].map((suit) => (
                        <div key={suit} className="grid grid-cols-13 gap-1">
                          {RANK_ORDER.map((rank) => {
                            const card = makeCard(rank, suit);
                            const cell = heatmapResult.cells[card];
                            if (cell.dead) {
                              return (
                                <div
                                  key={card}
                                  className="py-1.5 rounded border border-white/5 bg-white/3 text-center opacity-30"
                                >
                                  <div className="text-[10px] font-bold text-slate-500 leading-none">
                                    {RANK_CHARS[rank]}
                                    {SUIT_SYMBOLS[suit]}
                                  </div>
                                  <div className="text-[8px] text-slate-600 mt-0.5">—</div>
                                </div>
                              );
                            }
                            return (
                              <button
                                key={card}
                                type="button"
                                onClick={() => dealRunoutCard(card)}
                                title={`Deal ${cardToString(card)} · Equity ${cell.equityPct}% (${cell.deltaPct >= 0 ? '+' : ''}${cell.deltaPct}%)`}
                                className={`py-1 rounded border text-center transition-transform hover:scale-105 cursor-pointer ${runoutCellStyle(
                                  cell.deltaPct,
                                )}`}
                              >
                                <div className="text-[10px] font-black leading-none">
                                  {RANK_CHARS[rank]}
                                  <span className="text-[8px]">{SUIT_SYMBOLS[suit]}</span>
                                </div>
                                <div className="text-[8px] font-bold tabular-nums mt-0.5">
                                  {Math.round(cell.equityPct)}%
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
