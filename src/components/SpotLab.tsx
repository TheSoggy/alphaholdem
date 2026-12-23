import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Brain,
  CheckCircle2,
  Cpu,
  Flame,
  FlaskConical,
  GitBranch,
  Grid3X3,
  Loader2,
  Lock,
  Paintbrush,
  RotateCcw,
  Shuffle,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Card } from '../engine/cards';
import {
  ALL_HAND_CLASSES,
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

export interface SpotLabPreset {
  id: number;
  heroCards: [Card, Card];
  board: Card[];
  heroIsBtn: boolean;
  effStackBB: 25 | 50 | 100 | 200;
  potBB: number;
  facingBetBB: number;
  initialTab?: 'hero' | 'range' | 'runouts';
}

interface SpotLabProps {
  fourColor: boolean;
  heroProfile: OpponentProfile;
  initialSpot?: SpotLabPreset | null;
}

type SlotTarget =
  | { kind: 'hero'; idx: 0 | 1 }
  | { kind: 'board'; idx: 0 | 1 | 2 | 3 | 4 };

type VillainChoice = 'gto' | 'nit' | 'station' | 'maniac' | 'self';
type SolverTab = 'hero' | 'range' | 'runouts';

interface TreeNode {
  label: string;
  actorIsBtn: boolean;
  board: Card[];
  potBB: number;
  facingBetBB: number;
  effStackBB: number;
  actorRange?: Record<string, number>;
  oppRange?: Record<string, number>;
}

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

function makeRangePreset(
  preset: 'top20' | 'pairs_broadways' | 'capped' | 'polarized' | 'all',
): Record<string, number> {
  const out: Record<string, number> = {};
  const rankVal = (ch: string) => (RANK_CHARS as readonly string[]).indexOf(ch);
  for (const hc of ALL_HAND_CLASSES) {
    const r1 = rankVal(hc[0]);
    const r2 = rankVal(hc[1]);
    const suited = hc.endsWith('s');
    const pair = r1 === r2;

    if (preset === 'all') {
      out[hc] = 1;
    } else if (preset === 'top20') {
      const keep =
        (pair && r1 >= 5) ||
        (r1 === 12 && (suited || r2 >= 8)) ||
        (r1 === 11 && r2 >= 8) ||
        (suited && r1 >= 9 && r2 >= 7);
      out[hc] = keep ? 1 : 0;
    } else if (preset === 'pairs_broadways') {
      const keep = pair || (r1 >= 8 && r2 >= 8);
      out[hc] = keep ? 1 : 0;
    } else if (preset === 'capped') {
      // Flatting range: excludes AA/KK/QQ/AK, keeps medium pairs, suited connectors, suited broadways
      const isPremium = (pair && r1 >= 10) || (r1 === 12 && r2 === 11);
      const keep =
        !isPremium &&
        ((pair && r1 >= 1) ||
          (suited && (r1 >= 8 || r1 - r2 <= 2)) ||
          (r1 === 12 && r2 >= 6) ||
          (r1 >= 9 && r2 >= 8));
      out[hc] = keep ? 1 : 0;
    } else {
      // Polarized: top premiums + low suited wheel/connectors bluffs
      const top = (pair && r1 >= 9) || (r1 === 12 && r2 >= 10) || (suited && r1 === 11 && r2 === 10);
      const bluff = suited && ((r1 === 12 && r2 <= 4) || (r1 <= 7 && r1 - r2 === 1));
      out[hc] = top ? 1 : bluff ? 0.75 : 0;
    }
  }
  return out;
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

export const SpotLab: React.FC<SpotLabProps> = ({ fourColor, heroProfile, initialSpot }) => {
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

  // Solver View Tabs, Node-Locking, Game-Tree Navigation, and Custom Villain Range
  const [solverTab, setSolverTab] = useState<SolverTab>('hero');
  const [nodeLockMode, setNodeLockMode] = useState<NodeLockMode>('nash');
  const [lockFoldPct, setLockFoldPct] = useState<number>(65);
  const [lockBluffPct, setLockBluffPct] = useState<number>(50);
  const [inspectedHandClass, setInspectedHandClass] = useState<string | null>(null);

  // Interactive Game-Tree Stack (empty = root node)
  const [treePath, setTreePath] = useState<TreeNode[]>([]);
  const [streetPickerOpen, setStreetPickerOpen] = useState(false);
  // Custom Manual Villain Range override (null = auto GTO preflop range)
  const [customVillainRange, setCustomVillainRange] = useState<Record<string, number> | null>(null);
  const [rangeEditorOpen, setRangeEditorOpen] = useState(false);

  const [gtoResult, setGtoResult] = useState<CoachAnalysis | null>(null);
  const [expResult, setExpResult] = useState<CoachAnalysis | null>(null);
  const [solving, setSolving] = useState(false);

  const [subgameResult, setSubgameResult] = useState<SubgameSolution | null>(null);
  const [subgameSolving, setSubgameSolving] = useState(false);

  const [heatmapResult, setHeatmapResult] = useState<RunoutHeatmapResult | null>(null);
  const [heatmapSolving, setHeatmapSolving] = useState(false);
  const [heatmapMode, setHeatmapMode] = useState<'hero' | 'range'>('hero');

  // Hydrate when opened from "Open in Spot Lab" bridge
  useEffect(() => {
    if (!initialSpot) return;
    setHeroCards([initialSpot.heroCards[0], initialSpot.heroCards[1]]);
    const nb: (Card | null)[] = [null, null, null, null, null];
    initialSpot.board.slice(0, 5).forEach((c, idx) => {
      nb[idx] = c;
    });
    setBoardCards(nb);
    setHeroIsBtn(initialSpot.heroIsBtn);
    setEffStackBB(initialSpot.effStackBB);
    setPotBB(Math.max(2, Math.round(initialSpot.potBB)));
    setFacingBetBB(Math.max(0, Math.round(initialSpot.facingBetBB)));
    setTreePath([]);
    setCustomVillainRange(null);
    if (initialSpot.initialTab) {
      setSolverTab(initialSpot.initialTab);
    } else if (initialSpot.board.length >= 3) {
      setSolverTab('range');
    } else {
      setSolverTab('hero');
    }
  }, [initialSpot?.id]);

  // Reset game-tree navigation whenever root geometry or board changes
  useEffect(() => {
    setTreePath([]);
  }, [heroCards, boardCards, heroIsBtn, effStackBB, potBB, facingBetBB]);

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

  useEffect(() => {
    if (solverTab === 'range' && !isPostflop) setSolverTab('hero');
    if (solverTab === 'runouts' && !canRunout) setSolverTab('hero');
  }, [solverTab, isPostflop, canRunout]);

  const activeTreeNode: TreeNode | null =
    treePath.length > 0 ? treePath[treePath.length - 1] : null;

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

  // 2. Real-Time Postflop 13x13 CFR+ Subgame Solver (Node-Locking + Game-Tree + Custom Villain Range)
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

    const curActorIsBtn = activeTreeNode ? activeTreeNode.actorIsBtn : heroIsBtn;
    const curBoard = activeTreeNode ? activeTreeNode.board : compactBoard;
    const curPotBB = activeTreeNode ? activeTreeNode.potBB : potBB;
    const curFacingBB = activeTreeNode ? activeTreeNode.facingBetBB : facingBetBB;
    const curEffStackBB = activeTreeNode ? activeTreeNode.effStackBB : effStackBB;
    const curHeroRange = activeTreeNode ? activeTreeNode.actorRange : undefined;
    const curVilRange = activeTreeNode
      ? activeTreeNode.oppRange
      : customVillainRange ?? undefined;

    engineClient
      .solveSubgame({
        heroCards: [heroCards[0], heroCards[1]],
        board: curBoard,
        heroIsBtn: curActorIsBtn,
        effStackBB: curEffStackBB,
        potBB: curPotBB,
        facingBetBB: curFacingBB,
        nodeLock,
        customHeroRange: curHeroRange,
        customVillainRange: curVilRange,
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
    activeTreeNode,
    customVillainRange,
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
      .getRunoutHeatmap(state, 0, heatmapMode)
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
  }, [solverTab, canRunout, heroCards, compactBoard, heroIsBtn, effStackBB, potBB, facingBetBB, heatmapMode]);

  const handleStepGameTree = (actionIdx: number) => {
    if (!subgameResult) return;
    const actType = subgameResult.actionTypes[actionIdx];
    if (actType === 'fold') return; // terminal node

    const curActorIsBtn = activeTreeNode ? activeTreeNode.actorIsBtn : heroIsBtn;
    const curBoard = activeTreeNode ? activeTreeNode.board : compactBoard;
    const curPot = activeTreeNode ? activeTreeNode.potBB : potBB;
    const curFacing = activeTreeNode ? activeTreeNode.facingBetBB : facingBetBB;
    const curStack = activeTreeNode ? activeTreeNode.effStackBB : effStackBB;
    const addSize = subgameResult.actionSizesBB[actionIdx] ?? 0;

    // Actor took actionIdx -> Bayes-narrowed actor range becomes the NEXT node's opponent range!
    const nextOppRange = subgameResult.heroNextRanges[actionIdx];
    const nextActorRange = subgameResult.villainRangeWeights;

    const isCheck = actType === 'passive' && curFacing === 0;
    const isCall = actType === 'passive' && curFacing > 0;

    const nextPot = Math.round((curPot + addSize) * 10) / 10;
    const nextFacing = isCheck || isCall ? 0 : Math.round(Math.max(0, addSize - curFacing) * 10) / 10;
    const nextStack = Math.max(1, Math.round((curStack - addSize) * 10) / 10);

    const actorName = curActorIsBtn ? 'BTN' : 'BB';
    const nextNode: TreeNode = {
      label: `${actorName} ${subgameResult.actionLabels[actionIdx]}`,
      actorIsBtn: !curActorIsBtn,
      board: curBoard,
      potBB: nextPot,
      facingBetBB: nextFacing,
      effStackBB: nextStack,
      actorRange: nextActorRange,
      oppRange: nextOppRange,
    };
    setTreePath((prev) => [...prev, nextNode]);
  };

  const handleDealTreeStreetCard = (card: Card) => {
    if (!subgameResult) return;
    const curBoard = activeTreeNode ? activeTreeNode.board : compactBoard;
    if (curBoard.length >= 5 || curBoard.includes(card)) return;
    const curActorIsBtn = activeTreeNode ? activeTreeNode.actorIsBtn : heroIsBtn;
    const curPot = activeTreeNode ? activeTreeNode.potBB : potBB;
    const curStack = activeTreeNode ? activeTreeNode.effStackBB : effStackBB;
    const nextBoard = [...curBoard, card];
    // On new street (Turn or River), BB (OOP, actorIsBtn=false) acts first with preserved ranges!
    const bbRange = curActorIsBtn
      ? subgameResult.villainRangeWeights
      : subgameResult.heroRangeWeights;
    const btnRange = curActorIsBtn
      ? subgameResult.heroRangeWeights
      : subgameResult.villainRangeWeights;
    const streetTag = nextBoard.length === 4 ? 'Turn' : 'River';
    setTreePath((prev) => [
      ...prev,
      {
        label: `${streetTag} ${cardToString(card)}`,
        actorIsBtn: false,
        board: nextBoard,
        potBB: curPot,
        facingBetBB: 0,
        effStackBB: curStack,
        actorRange: bbRange,
        oppRange: btnRange,
      },
    ]);
    setStreetPickerOpen(false);
  };

  const toggleCustomVillainCell = (hc: string) => {
    setCustomVillainRange((prev) => {
      const base: Record<string, number> =
        prev ?? { ...(subgameResult?.villainRangeWeights ?? makeRangePreset('all')) };
      const cur = base[hc] ?? 0;
      const nextVal = cur <= 0.05 ? 1 : cur >= 0.9 ? 0.5 : 0;
      return { ...base, [hc]: nextVal };
    });
  };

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

  const activeVillainRangeMap = customVillainRange ?? subgameResult?.villainRangeWeights ?? null;
  const villainRangePct = useMemo(() => {
    if (!activeVillainRangeMap) return 100;
    let total = 0;
    for (const hc of ALL_HAND_CLASSES) total += activeVillainRangeMap[hc] ?? 0;
    return Math.round((total / ALL_HAND_CLASSES.length) * 100);
  }, [activeVillainRangeMap]);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-2.5 sm:px-4 py-3">
      <div className="max-w-6xl mx-auto space-y-3 pb-20 sm:pb-8">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-[#f5c430]" />
            <h1 className="text-sm sm:text-base font-black text-white">
              Freeform Spot Solver & CFR+ Game-Tree Lab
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
                  {subgameResult.engine === 'wasm' ? 'WASM CFR+' : 'CFR+'} · {subgameResult.iterations} iters · {subgameResult.solveMs}ms
                </span>
              )}
            </div>

            {/* TAB 1: HERO HAND */}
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

            {/* TAB 2: POSTFLOP 13x13 CFR+ GAME-TREE + NODE-LOCKING + CUSTOM VILLAIN RANGE */}
            {solverTab === 'range' && (
              <div className="space-y-2.5">
                {/* Interactive Game-Tree Breadcrumb & Node Stepper */}
                <div className="rounded-xl bg-[#13161c] border border-white/10 p-2 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1 flex-wrap text-[11px]">
                      <GitBranch className="w-3.5 h-3.5 text-[#f5c430]" />
                      <button
                        type="button"
                        onClick={() => setTreePath([])}
                        className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                          treePath.length === 0
                            ? 'bg-[#f5c430] text-[#13161c]'
                            : 'bg-white/8 text-slate-300 hover:text-white'
                        }`}
                      >
                        Root ({heroIsBtn ? 'BTN' : 'BB'})
                      </button>
                      {treePath.map((node, idx) => (
                        <React.Fragment key={idx}>
                          <ArrowRight className="w-3 h-3 text-slate-500" />
                          <button
                            type="button"
                            onClick={() => setTreePath((prev) => prev.slice(0, idx + 1))}
                            className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                              idx === treePath.length - 1
                                ? 'bg-sky-500/30 border border-sky-400/50 text-sky-200'
                                : 'bg-white/8 text-slate-300 hover:text-white'
                            }`}
                          >
                            {node.label}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setRangeEditorOpen((v) => !v)}
                        className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer ${
                          rangeEditorOpen || customVillainRange
                            ? 'bg-purple-500/25 border border-purple-400/50 text-purple-200'
                            : 'bg-white/8 text-slate-300 hover:text-white'
                        }`}
                      >
                        <Paintbrush className="w-3 h-3" />
                        Villain Range {customVillainRange ? `(${villainRangePct}%)` : '(Auto)'}
                      </button>
                      {treePath.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setTreePath([])}
                          className="p-1 rounded-lg bg-white/8 hover:bg-white/15 text-slate-300 cursor-pointer"
                          title="Reset to Root"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Step Forward into Opponent Response Matrix */}
                  {subgameResult && (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-[10px] font-bold uppercase text-slate-400 mr-1">
                        Explore Line ({activeTreeNode ? (activeTreeNode.actorIsBtn ? 'BTN' : 'BB') : heroIsBtn ? 'BTN' : 'BB'}):
                      </span>
                      {subgameResult.actionLabels.map((lbl, idx) => {
                        const isFold = subgameResult.actionTypes[idx] === 'fold';
                        const pct = Math.round(subgameResult.aggregateFreqs[idx] * 100);
                        return (
                          <button
                            key={lbl}
                            type="button"
                            disabled={isFold}
                            onClick={() => handleStepGameTree(idx)}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold text-white transition-transform cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed hover:scale-105`}
                            style={{
                              background: `${ACTION_COLOR[subgameResult.actionTypes[idx]]}35`,
                              border: `1px solid ${ACTION_COLOR[subgameResult.actionTypes[idx]]}`,
                            }}
                          >
                            {lbl} ({pct}%) {!isFold && <ArrowRight className="w-2.5 h-2.5" />}
                          </button>
                        );
                      })}
                      {(activeTreeNode ? activeTreeNode.board.length : compactBoard.length) < 5 && (
                        <button
                          type="button"
                          onClick={() => setStreetPickerOpen((v) => !v)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/50 text-emerald-200 cursor-pointer"
                        >
                          + Deal {(activeTreeNode ? activeTreeNode.board.length : compactBoard.length) === 3 ? 'Turn' : 'River'}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Quick Next-Street Card Picker (preserves narrowed ranges!) */}
                  {streetPickerOpen && (
                    <div className="pt-1.5 border-t border-white/8 space-y-1">
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-bold text-emerald-300">
                          Pick {(activeTreeNode ? activeTreeNode.board.length : compactBoard.length) === 3 ? 'Turn' : 'River'} card (keeps narrowed ranges):
                        </span>
                        <button
                          type="button"
                          onClick={() => setStreetPickerOpen(false)}
                          className="text-slate-400 hover:text-white cursor-pointer"
                        >
                          Close
                        </button>
                      </div>
                      {[3, 2, 1, 0].map((suit) => {
                        const deadSet = new Set<Card>([
                          ...(activeTreeNode ? activeTreeNode.board : compactBoard),
                          ...(heroCards.filter((c): c is Card => c !== null)),
                        ]);
                        return (
                          <div key={suit} className="grid grid-cols-13 gap-0.5">
                            {RANK_ORDER.map((rank) => {
                              const c = makeCard(rank, suit);
                              const used = deadSet.has(c);
                              return (
                                <button
                                  key={c}
                                  type="button"
                                  disabled={used}
                                  onClick={() => handleDealTreeStreetCard(c)}
                                  className={`py-0.5 rounded text-[9px] font-black cursor-pointer ${
                                    used
                                      ? 'bg-white/4 text-slate-600 cursor-not-allowed'
                                      : 'bg-white/10 hover:bg-emerald-400 hover:text-[#13161c] text-slate-200'
                                  }`}
                                >
                                  {RANK_CHARS[rank]}
                                  {SUIT_SYMBOLS[suit]}
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Custom Manual Villain Range Painter */}
                {rangeEditorOpen && (
                  <div className="rounded-xl bg-[#13161c] border border-purple-400/35 p-2.5 space-y-2 animate-sheet-up">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[11px] font-bold text-purple-200">
                        Paint Villain Starting Range ({villainRangePct}% of combos · click cells to cycle 100% / 50% / 0%)
                      </span>
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => setCustomVillainRange(null)}
                          className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] font-bold text-slate-200 cursor-pointer"
                        >
                          Auto GTO
                        </button>
                        {(
                          [
                            ['top20', 'Top 20%'],
                            ['pairs_broadways', 'Pairs+BWay'],
                            ['capped', 'Capped'],
                            ['polarized', 'Polarized'],
                            ['all', '100%'],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setCustomVillainRange(makeRangePreset(id))}
                            className="px-1.5 py-0.5 rounded bg-purple-500/20 hover:bg-purple-500/35 text-[10px] font-bold text-purple-100 cursor-pointer"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-13 gap-[2px] select-none">
                      {RANK_ORDER.map((_, rIdx) =>
                        RANK_ORDER.map((__, cIdx) => {
                          const hc = gridHandClass(rIdx, cIdx);
                          const w = activeVillainRangeMap?.[hc] ?? 0;
                          return (
                            <button
                              key={hc}
                              type="button"
                              onClick={() => toggleCustomVillainCell(hc)}
                              className={`aspect-square rounded-[2px] text-[8px] font-black flex items-center justify-center cursor-pointer transition-colors ${
                                w >= 0.85
                                  ? 'bg-purple-500 text-white'
                                  : w >= 0.25
                                    ? 'bg-purple-500/45 text-purple-100'
                                    : 'bg-white/6 text-slate-500'
                              }`}
                            >
                              {hc}
                            </button>
                          );
                        }),
                      )}
                    </div>
                  </div>
                )}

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
                            Actor {subgameResult.heroRangeEquityPct}% vs {subgameResult.villainRangeEquityPct}%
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
                            Actor {subgameResult.heroNutSharePct}% vs {subgameResult.villainNutSharePct}%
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

                    {/* Aggregate Strategy Bar */}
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

                    {/* Full 13x13 Postflop CFR+ Matrix */}
                    <div className="grid grid-cols-13 gap-[2px] bg-[#13161c] p-1.5 rounded-xl border border-white/10 select-none">
                      {RANK_ORDER.map((_, rIdx) =>
                        RANK_ORDER.map((__, cIdx) => {
                          const hc = gridHandClass(rIdx, cIdx);
                          const cell = subgameResult.matrix[hc];
                          const isHero = hc === heroHandClass && treePath.length % 2 === 0;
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

                        {/* Combo-Level Suit Breakdown (Flush Draw vs Backdoor FD vs Blockers) */}
                        {inspectedCell.combos && inspectedCell.combos.length > 0 && (
                          <div className="pt-1.5 border-t border-white/8 space-y-1">
                            <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                              Suit / Combo Breakdown ({inspectedCell.combos.length} suit group{inspectedCell.combos.length > 1 ? 's' : ''})
                            </div>
                            {inspectedCell.combos.map((cb, cIdx) => (
                              <div key={cIdx} className="flex items-center gap-2 text-[10px]">
                                <span className="font-black text-white w-12 shrink-0 tabular-nums">
                                  {cardToString(cb.cards[0])} {cardToString(cb.cards[1])}
                                </span>
                                <span className="px-1.5 py-0.2 rounded bg-white/8 text-slate-300 font-semibold w-24 shrink-0 truncate">
                                  {cb.suitTag}
                                </span>
                                <div className="flex-1 h-2 rounded-full overflow-hidden flex bg-white/10">
                                  {cb.probs.map((p, aIdx) =>
                                    p > 0.01 ? (
                                      <div
                                        key={aIdx}
                                        style={{
                                          width: `${p * 100}%`,
                                          background: ACTION_COLOR[subgameResult.actionTypes[aIdx]],
                                        }}
                                        title={`${subgameResult.actionLabels[aIdx]}: ${Math.round(p * 100)}%`}
                                      />
                                    ) : null,
                                  )}
                                </div>
                                <span className="text-emerald-300 font-bold tabular-nums w-12 text-right shrink-0">
                                  {cb.equityPct}%
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Flopzilla-Style Equity Distribution Curve + Board Hit Breakdown */}
                    {subgameResult.equityCurve && subgameResult.equityCurve.length > 1 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                        {/* Cumulative Equity Distribution Curve (PioSOLVER / GTO Wizard style) */}
                        <div className="rounded-xl bg-[#13161c] border border-white/8 p-2.5 space-y-1.5">
                          <div className="flex items-center justify-between text-[10px] font-bold">
                            <span className="uppercase tracking-wider text-slate-400">
                              Equity Distribution Curve
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="text-emerald-300">● Actor</span>
                              <span className="text-rose-300">● Opp</span>
                            </div>
                          </div>
                          <svg viewBox="0 0 220 96" className="w-full h-24 overflow-visible">
                            {[25, 50, 75].map((lvl) => (
                              <line
                                key={lvl}
                                x1={0}
                                y1={88 - (lvl / 100) * 80}
                                x2={220}
                                y2={88 - (lvl / 100) * 80}
                                stroke="rgba(255,255,255,0.08)"
                                strokeDasharray="3 3"
                              />
                            ))}
                            <polyline
                              fill="none"
                              stroke="#fb7185"
                              strokeWidth="2"
                              points={subgameResult.equityCurve
                                .map((pt) => `${(pt.pct / 100) * 220},${88 - (pt.villainEq / 100) * 80}`)
                                .join(' ')}
                            />
                            <polyline
                              fill="none"
                              stroke="#34d399"
                              strokeWidth="2.2"
                              points={subgameResult.equityCurve
                                .map((pt) => `${(pt.pct / 100) * 220},${88 - (pt.heroEq / 100) * 80}`)
                                .join(' ')}
                            />
                          </svg>
                          <div className="flex justify-between text-[9px] text-slate-500">
                            <span>0% (Weakest)</span>
                            <span>50%</span>
                            <span>100% (Nuts)</span>
                          </div>
                        </div>

                        {/* Side-by-Side Board Hit Distribution */}
                        <div className="rounded-xl bg-[#13161c] border border-white/8 p-2.5 space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                            <span>Board Hit Breakdown</span>
                            <span>Actor / Opp</span>
                          </div>
                          {subgameResult.hitBreakdown.map((row) => (
                            <div key={row.label} className="space-y-0.5">
                              <div className="flex items-center justify-between text-[10px]">
                                <span className="text-slate-300 truncate">{row.label}</span>
                                <span className="tabular-nums font-bold">
                                  <span className="text-emerald-300">{row.heroPct.toFixed(0)}%</span>
                                  <span className="text-slate-500 mx-1">/</span>
                                  <span className="text-rose-300">{row.villainPct.toFixed(0)}%</span>
                                </span>
                              </div>
                              <div className="grid grid-cols-2 gap-1 h-1">
                                <div className="bg-white/8 rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-emerald-400"
                                    style={{ width: `${Math.min(100, row.heroPct)}%` }}
                                  />
                                </div>
                                <div className="bg-white/8 rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-rose-400"
                                    style={{ width: `${Math.min(100, row.villainPct)}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          ))}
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

            {/* TAB 3: 52-CARD RUNOUT HEATMAP (HERO HAND OR FULL RANGE SHIFT) */}
            {solverTab === 'runouts' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 bg-[#13161c] p-0.5 rounded-lg border border-white/10">
                    <button
                      type="button"
                      onClick={() => setHeatmapMode('hero')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                        heatmapMode === 'hero'
                          ? 'bg-[#f5c430] text-[#13161c]'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Hero Hand Shift
                    </button>
                    <button
                      type="button"
                      onClick={() => setHeatmapMode('range')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                        heatmapMode === 'range'
                          ? 'bg-[#f5c430] text-[#13161c]'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Range-vs-Range Shift
                    </button>
                  </div>
                  <span className="text-[10px] text-slate-400">
                    Tap any card to deal it onto the board
                  </span>
                </div>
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
