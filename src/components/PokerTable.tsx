import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  ChevronRight,
  Clock,
  Dices,
  FlaskConical,
  History,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Trophy,
} from 'lucide-react';
import type { Card } from '../engine/cards';
import type { ActionGrade, CoachAnalysis } from '../engine/coach';
import { analyzeHandContext, computeHandVsHandEquity } from '../engine/equity';
import { getLegalActions, otherSeat, roundChips } from '../engine/game';
import type { HandState, PlayerAction, SeatIndex } from '../engine/types';
import { triggerHaptic } from '../utils/haptics';
import { PlayingCard } from './PlayingCard';

export interface LiveGradeToast {
  id: number;
  grade: ActionGrade;
  evLossBB: number;
  bestLabel: string;
}

interface PokerTableProps {
  hand: HandState;
  heroSeat: SeatIndex;
  fourColor: boolean;
  displayBB: boolean;
  allInRunoutDrama?: boolean;
  betPresets?: [number, number, number];
  showRngPill?: boolean;
  opponentSubtitle?: string;
  isOpponentThinking?: boolean;
  canReviewHand?: boolean;
  showCoachButton?: boolean;
  liveCoachHint?: CoachAnalysis | null;
  liveGradeToast?: LiveGradeToast | null;
  matchWinner?: SeatIndex | null;
  isSpectator?: boolean;
  turnDeadlineMs?: number | null;
  rabbitCards?: Card[] | null;
  extraPostHandActions?: React.ReactNode;
  onAction: (action: PlayerAction) => void;
  onNextHand: () => void;
  onRematch?: () => void;
  onOpenCoach?: () => void;
  onReviewCurrentHand?: () => void;
  onOpenInSpotLab?: () => void;
}

export function formatAmount(chips: number, bb: number, displayBB: boolean): string {
  if (displayBB) {
    const val = chips / bb;
    return `${Number.isInteger(val) ? val : val.toFixed(1).replace(/\.0$/, '')} bb`;
  }
  return `$${Number.isInteger(chips) ? chips : chips.toFixed(2).replace(/\.00$/, '')}`;
}

export const PokerTable: React.FC<PokerTableProps> = ({
  hand,
  heroSeat,
  fourColor,
  displayBB,
  allInRunoutDrama = true,
  betPresets = [33, 66, 125],
  showRngPill = true,
  opponentSubtitle,
  isOpponentThinking = false,
  canReviewHand = false,
  showCoachButton = true,
  liveCoachHint,
  liveGradeToast = null,
  matchWinner = null,
  isSpectator = false,
  turnDeadlineMs = null,
  rabbitCards = null,
  extraPostHandActions,
  onAction,
  onNextHand,
  onRematch,
  onOpenCoach,
  onReviewCurrentHand,
  onOpenInSpotLab,
}) => {
  const villainSeat = otherSeat(heroSeat);
  const hero = hand.players[heroSeat];
  const villain = hand.players[villainSeat];
  const isHeroTurn = !isSpectator && !hand.result && hand.toAct === heroSeat;
  const legal = useMemo(() => getLegalActions(hand, heroSeat), [hand, heroSeat]);
  const bb = hand.bigBlind;

  // Mixed-Strategy RNG Roll (1..100), refreshes on every new decision point
  const [rngRoll, setRngRoll] = useState<number>(() => Math.floor(Math.random() * 100) + 1);
  useEffect(() => {
    if (isHeroTurn) {
      setRngRoll(Math.floor(Math.random() * 100) + 1);
    }
  }, [isHeroTurn, hand.handNumber, hand.actions.length]);

  const fireAction = (act: PlayerAction) => {
    triggerHaptic(act.type === 'all_in' ? 'heavy' : act.type === 'fold' ? 'light' : 'medium');
    onAction(act);
  };

  // TV-Style All-In Street-by-Street Equity Runout state
  const [revealCount, setRevealCount] = useState<number>(hand.board.length);
  const animatedHandRef = useRef<string>('');

  useEffect(() => {
    if (!hand.result || hand.result.reason !== 'showdown' || !allInRunoutDrama) {
      setRevealCount(hand.board.length);
      return;
    }

    const handKey = `${hand.handNumber}_${hand.actions.length}`;
    if (animatedHandRef.current === handKey) return;

    // Determine what street the final betting action occurred on
    const lastDec = [...hand.actions]
      .reverse()
      .find((a) => a.type !== 'post_sb' && a.type !== 'post_bb');
    const lastStreet = lastDec?.street ?? 'river';
    const startBoardLen =
      lastStreet === 'preflop' ? 0 : lastStreet === 'flop' ? 3 : lastStreet === 'turn' ? 4 : 5;

    if (startBoardLen >= 5 || !hero.holeCards || !villain.holeCards) {
      setRevealCount(hand.board.length);
      return;
    }

    animatedHandRef.current = handKey;
    const steps: number[] = [];
    if (startBoardLen === 0) steps.push(0, 3, 4, 5);
    else if (startBoardLen === 3) steps.push(3, 4, 5);
    else if (startBoardLen === 4) steps.push(4, 5);

    setRevealCount(steps[0]);
    const timers: number[] = [];
    for (let i = 1; i < steps.length; i++) {
      timers.push(
        window.setTimeout(() => {
          setRevealCount(steps[i]);
        }, i * 850),
      );
    }
    return () => timers.forEach((t) => clearTimeout(t));
  }, [hand, allInRunoutDrama, hero.holeCards, villain.holeCards]);

  const isRunningOut = Boolean(hand.result?.reason === 'showdown' && revealCount < 5);
  const visibleBoard = isRunningOut ? hand.board.slice(0, revealCount) : hand.board;

  // Live TV-style Win% equity badges during All-In runout
  const runoutEquity = useMemo(() => {
    if (
      hand.result?.reason !== 'showdown' ||
      !hero.holeCards ||
      !villain.holeCards ||
      (!isRunningOut && revealCount === 5 && animatedHandRef.current !== `${hand.handNumber}_${hand.actions.length}`)
    ) {
      return null;
    }
    const [hEq, vEq] = computeHandVsHandEquity(hero.holeCards, villain.holeCards, visibleBoard, 10000);
    return { heroPct: Math.round(hEq * 100), villainPct: Math.round(vEq * 100) };
  }, [hand, hero.holeCards, villain.holeCards, visibleBoard, isRunningOut, revealCount]);

  // Shot clock ticking countdown (Online H2H)
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!turnDeadlineMs || hand.result) {
      setSecondsLeft(null);
      return;
    }
    const update = () => {
      setSecondsLeft(Math.max(0, Math.ceil((turnDeadlineMs - Date.now()) / 1000)));
    };
    update();
    const id = window.setInterval(update, 400);
    return () => clearInterval(id);
  }, [turnDeadlineMs, hand.result]);

  // Bet/raise target total
  const [betTarget, setBetTarget] = useState<number>(legal.minRaiseTo);

  useEffect(() => {
    if (legal.canBet || legal.canRaise) {
      let defaultTarget = legal.minRaiseTo;
      if (hand.street === 'preflop' && hand.currentBet === bb) {
        defaultTarget = roundChips(bb * 2.5);
      } else if (hand.street !== 'preflop' && legal.canBet) {
        defaultTarget = roundChips(hand.pot * 0.5);
      } else if (legal.canRaise) {
        defaultTarget = roundChips(hand.currentBet * 2.6);
      }
      setBetTarget(
        roundChips(Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, defaultTarget))),
      );
    }
  }, [hand.street, hand.pot, hand.currentBet, legal.minRaiseTo, legal.maxRaiseTo, legal.canBet, legal.canRaise, bb]);

  const presets = useMemo(() => {
    if (!legal.canBet && !legal.canRaise) return [];
    const list: { label: string; amount: number }[] = [];
    const pushUnique = (label: string, raw: number) => {
      const clamped = roundChips(Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, raw)));
      if (!list.some((p) => Math.abs(p.amount - clamped) < 0.01)) {
        list.push({ label, amount: clamped });
      }
    };

    if (hand.street === 'preflop') {
      if (hand.currentBet <= bb) {
        pushUnique('2x', bb * 2);
        pushUnique('2.5x', bb * 2.5);
        pushUnique('3x', bb * 3);
      } else {
        pushUnique('Min', legal.minRaiseTo);
        pushUnique('2.5x', hand.currentBet * 2.5);
        pushUnique('3.5x', hand.currentBet * 3.5);
      }
      pushUnique('All-In', legal.maxRaiseTo);
    } else if (legal.canBet) {
      for (const pct of betPresets) {
        pushUnique(`${pct}%`, hand.pot * (pct / 100));
      }
      pushUnique('All-In', legal.maxRaiseTo);
    } else {
      pushUnique('Min', legal.minRaiseTo);
      pushUnique('2.5x', hand.currentBet * 2.5);
      pushUnique('Pot', hand.pot + hand.currentBet * 2);
      pushUnique('All-In', legal.maxRaiseTo);
    }
    return list;
  }, [hand.street, hand.pot, hand.currentBet, legal, bb, betPresets]);

  // Desktop keyboard shortcuts (F Fold, C Check/Call, R Bet/Raise, A All-In, 1-5 Bet Presets, Space Next)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (hand.result) {
        if (isRunningOut && (key === ' ' || key === 'enter')) {
          e.preventDefault();
          setRevealCount(5);
          return;
        }
        if ((key === ' ' || key === 'enter') && matchWinner === null) {
          e.preventDefault();
          onNextHand();
        }
        return;
      }
      if (!isHeroTurn) return;
      if (key >= '1' && key <= '5' && (legal.canBet || legal.canRaise)) {
        const idx = Number(key) - 1;
        if (presets[idx]) {
          e.preventDefault();
          setBetTarget(presets[idx].amount);
        }
        return;
      }
      if (key === 'f' && legal.canFold) {
        e.preventDefault();
        fireAction({ type: 'fold' });
      } else if (key === 'c') {
        if (legal.canCheck) {
          e.preventDefault();
          fireAction({ type: 'check' });
        } else if (legal.canCall) {
          e.preventDefault();
          fireAction({ type: 'call' });
        }
      } else if (key === 'r' && (legal.canBet || legal.canRaise)) {
        e.preventDefault();
        fireAction({
          type: betTarget >= legal.maxRaiseTo ? 'all_in' : legal.canBet ? 'bet' : 'raise',
          amount: betTarget,
        });
      } else if (key === 'a' && (legal.canBet || legal.canRaise)) {
        e.preventDefault();
        fireAction({ type: 'all_in', amount: legal.maxRaiseTo });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hand.result, isRunningOut, isHeroTurn, legal, betTarget, presets, matchWinner, onAction, onNextHand]);

  const heroHandCtx = useMemo(() => {
    if (!hero.holeCards) return null;
    return analyzeHandContext(hero.holeCards, visibleBoard);
  }, [hero.holeCards, visibleBoard]);

  const winningCardSet = useMemo(
    () => new Set(hand.result?.winningCards ?? []),
    [hand.result],
  );
  const showFinalShowdown = Boolean(hand.result && !isRunningOut);
  const isShowdown = hand.result?.reason === 'showdown';
  const revealVillainCards =
    (isShowdown || (hand.result && villain.holeCards !== null)) && villain.holeCards !== null;

  const potOddsPct =
    legal.callAmount > 0
      ? Math.round((legal.callAmount / Math.max(1, hand.pot + legal.callAmount)) * 100)
      : 0;
  const effStack = Math.min(hero.stack, villain.stack);
  const spr = (effStack / Math.max(1, hand.pot)).toFixed(1);

  const heroNetBB = hand.result ? hand.result.netChips[heroSeat] / bb : 0;
  const heroWon = hand.result?.winners.includes(heroSeat) ?? false;
  const isSplit = (hand.result?.winners.length ?? 0) === 2;

  const sliderStep = bb >= 2 ? 1 : 0.5;
  const stepBet = (delta: number) => {
    setBetTarget((cur) =>
      roundChips(Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, cur + delta))),
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col justify-between max-w-4xl w-full mx-auto px-2 sm:px-4 pt-1 pb-1">
      {/* Main Felt Arena */}
      <div className="flex-1 min-h-0 flex flex-col justify-between py-0.5 sm:py-2 relative">
        {/* Opponent Seat (Top) */}
        <div className="flex flex-col items-center gap-1 z-10">
          <div
            className={`flex items-center gap-2.5 px-3 py-1.5 rounded-2xl border transition-colors ${
              !hand.result && hand.toAct === villainSeat
                ? 'bg-[#232938] border-[#f5c430]/70 shadow-[0_0_16px_rgba(245,196,48,0.16)]'
                : 'bg-[#1c2029]/95 border-white/10'
            }`}
          >
            <div className="flex items-center gap-2">
              {hand.buttonSeat === villainSeat && (
                <span
                  title="Dealer / Small Blind"
                  className="w-5 h-5 rounded-full bg-[#f5c430] text-[#13161c] text-[10px] font-black flex items-center justify-center shrink-0 shadow"
                >
                  D
                </span>
              )}
              <div className="leading-tight">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs sm:text-sm font-bold text-white">{villain.name}</span>
                  {opponentSubtitle && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/8 text-slate-300 font-medium">
                      {opponentSubtitle}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-[#f5c430] tabular-nums">
                    {formatAmount(villain.stack, bb, displayBB)}
                  </span>
                  {runoutEquity && (
                    <span
                      className={`text-[10px] font-black px-1.5 py-0.2 rounded-full tabular-nums ${
                        runoutEquity.villainPct >= 50
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-rose-500/20 text-rose-300'
                      }`}
                    >
                      {runoutEquity.villainPct}%
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Villain Hole Cards */}
            <div className="flex items-center gap-1 ml-1">
              {revealVillainCards && villain.holeCards ? (
                <>
                  <PlayingCard
                    card={villain.holeCards[0]}
                    size="villain"
                    fourColor={fourColor}
                    highlight={showFinalShowdown && isShowdown && winningCardSet.has(villain.holeCards[0]) && !heroWon}
                    dimmed={showFinalShowdown && isShowdown && !winningCardSet.has(villain.holeCards[0])}
                  />
                  <PlayingCard
                    card={villain.holeCards[1]}
                    size="villain"
                    fourColor={fourColor}
                    highlight={showFinalShowdown && isShowdown && winningCardSet.has(villain.holeCards[1]) && !heroWon}
                    dimmed={showFinalShowdown && isShowdown && !winningCardSet.has(villain.holeCards[1])}
                  />
                </>
              ) : (
                <>
                  <PlayingCard faceDown size="villain" noAnimate />
                  <PlayingCard faceDown size="villain" noAnimate />
                </>
              )}
            </div>
          </div>

          {/* Villain action / bet pill */}
          <div className="h-5 flex items-center gap-2">
            {isOpponentThinking ? (
              <span className="text-[11px] font-semibold text-[#f5c430] animate-pulse">
                Thinking...
              </span>
            ) : (
              <>
                {villain.lastActionLabel && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white/10 text-slate-200">
                    {villain.lastActionLabel}
                  </span>
                )}
                {villain.streetBet > 0 && !hand.result && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#f5c430]/20 text-[#f5c430] border border-[#f5c430]/35 tabular-nums">
                    Bet {formatAmount(villain.streetBet, bb, displayBB)}
                  </span>
                )}
                {showFinalShowdown && isShowdown && hand.result?.evaluations[villainSeat] && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-black/40 text-slate-200 border border-white/10">
                    {hand.result.evaluations[villainSeat]!.label}
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Center Felt Table */}
        <div className="felt-oval relative mx-auto w-full max-w-2xl rounded-[40px] sm:rounded-[84px] border border-white/12 px-3 sm:px-8 py-3 sm:py-5 my-0.5 flex flex-col items-center justify-center gap-2 sm:gap-3">
          {/* Floating Live GTO Action Grade Toast */}
          {liveGradeToast && (
            <div
              key={liveGradeToast.id}
              className={`absolute top-2 right-3 sm:right-6 z-20 px-2.5 py-1 rounded-full border text-[10px] sm:text-[11px] font-black shadow-lg flex items-center gap-1.5 animate-pot-pop ${
                liveGradeToast.grade === 'Best'
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                  : liveGradeToast.grade === 'Good'
                    ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                    : liveGradeToast.grade === 'Inaccuracy'
                      ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                      : 'bg-rose-500/25 border-rose-400/55 text-rose-200'
              }`}
            >
              <span>
                {liveGradeToast.grade === 'Best'
                  ? '✓ Best'
                  : liveGradeToast.grade === 'Good'
                    ? '✓ Good'
                    : liveGradeToast.grade === 'Inaccuracy'
                      ? '! Inaccuracy'
                      : liveGradeToast.grade === 'Mistake'
                        ? '✕ Mistake'
                        : '✕ Blunder'}
              </span>
              {liveGradeToast.evLossBB > 0.05 && (
                <span className="tabular-nums opacity-90">
                  -{liveGradeToast.evLossBB.toFixed(2)}bb
                </span>
              )}
              {(liveGradeToast.grade === 'Mistake' || liveGradeToast.grade === 'Blunder') && (
                <span className="hidden sm:inline opacity-80 font-semibold">
                  (GTO: {liveGradeToast.bestLabel})
                </span>
              )}
            </div>
          )}

          {/* Top info pill */}
          <div className="flex items-center flex-wrap justify-center gap-1.5 text-[10px] sm:text-xs font-semibold text-emerald-100/75">
            <span className="px-2 py-0.5 rounded-full bg-black/30">
              #{hand.handNumber}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-black/30 tabular-nums">
              {hand.smallBlind}/{hand.bigBlind}
            </span>
            {hand.config.bombPot && (
              <span className="px-2 py-0.5 rounded-full bg-rose-500/30 border border-rose-400/50 text-rose-200 font-black uppercase tracking-wider">
                💣 Bomb Pot
              </span>
            )}
            {hand.config.bbAnte && !hand.config.bombPot && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/35 text-amber-200 font-bold">
                BB Ante
              </span>
            )}
            {hand.config.straddle && !hand.config.bombPot && (
              <span className="px-2 py-0.5 rounded-full bg-purple-500/25 border border-purple-400/40 text-purple-200 font-bold">
                2x Straddle
              </span>
            )}
            {hand.config.runItTwice && (
              <span className="px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/35 text-sky-200 font-bold">
                RIT 2x
              </span>
            )}
            <span className="px-2 py-0.5 rounded-full bg-black/30 uppercase tracking-wider text-emerald-200">
              {isRunningOut ? 'ALL-IN RUNOUT' : hand.street}
            </span>
            {!hand.result && (
              <span className="px-2 py-0.5 rounded-full bg-black/30 tabular-nums">
                SPR {spr}
              </span>
            )}
            {potOddsPct > 0 && isHeroTurn && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/30 tabular-nums">
                Odds {potOddsPct}%
              </span>
            )}
            {secondsLeft !== null && !hand.result && (
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-black tabular-nums ${
                  secondsLeft <= 8
                    ? 'bg-rose-500/30 text-rose-200 border border-rose-400/50 animate-pulse'
                    : 'bg-black/40 text-amber-200'
                }`}
              >
                <Clock className="w-3 h-3" />
                {secondsLeft}s
              </span>
            )}
          </div>

          {/* Pot Badge */}
          <div className="flex items-center gap-2 px-4 py-1 rounded-full bg-black/40 border border-[#f5c430]/30 shadow-inner">
            <span className="text-[11px] uppercase tracking-wider text-slate-300 font-semibold">
              Pot
            </span>
            <span className="text-base sm:text-lg font-black text-[#f5c430] tabular-nums">
              {formatAmount(hand.pot, bb, displayBB)}
            </span>
          </div>

          {/* 5 Community Board Cards (plus optional Rabbit Hunt preview cards) */}
          <div
            onClick={() => isRunningOut && setRevealCount(5)}
            className={`flex items-center justify-center gap-1.5 sm:gap-2.5 ${
              isRunningOut ? 'cursor-pointer' : ''
            }`}
            title={isRunningOut ? 'Tap to reveal remaining cards' : undefined}
          >
            {[0, 1, 2, 3, 4].map((idx) => {
              const card = visibleBoard[idx];
              if (card !== undefined) {
                return (
                  <PlayingCard
                    key={`b-${card}`}
                    card={card}
                    size="board"
                    fourColor={fourColor}
                    highlight={showFinalShowdown && isShowdown && winningCardSet.has(card)}
                    dimmed={showFinalShowdown && isShowdown && !winningCardSet.has(card)}
                  />
                );
              }
              // Show rabbit hunted cards faintly in remaining slots
              const rabbitIdx = idx - visibleBoard.length;
              if (rabbitCards && rabbitIdx >= 0 && rabbitIdx < rabbitCards.length) {
                return (
                  <div key={`rab-${idx}`} className="relative opacity-65">
                    <PlayingCard
                      card={rabbitCards[rabbitIdx]}
                      size="board"
                      fourColor={fourColor}
                    />
                    <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 px-1 rounded bg-black/80 text-[8px] font-bold uppercase text-amber-300">
                      Rabbit
                    </span>
                  </div>
                );
              }
              return <PlayingCard key={`empty-${idx}`} emptySlot size="board" />;
            })}
          </div>

          {/* Run It Twice — Second Independent All-In Board */}
          {showFinalShowdown && hand.result?.secondBoard && hand.result.secondBoard.length === 5 && (
            <div className="flex flex-col items-center gap-1 bg-black/35 border border-sky-400/30 rounded-2xl px-3 py-1.5 animate-sheet-up">
              <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-wider text-sky-300">
                <span>Run It Twice · Board 2</span>
                {hand.result.runItTwiceSummary && (
                  <span className="text-slate-300 normal-case font-semibold">
                    {hand.result.runItTwiceSummary}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-center gap-1 sm:gap-1.5">
                {hand.result.secondBoard.map((card, idx) => (
                  <PlayingCard
                    key={`b2-${idx}-${card}`}
                    card={card}
                    size="sm"
                    fourColor={fourColor}
                    noAnimate
                  />
                ))}
              </div>
            </div>
          )}

          {/* Live Coach Inline Hint Pill */}
          {liveCoachHint && isHeroTurn && (
            <button
              type="button"
              onClick={onOpenCoach}
              className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#13161c]/85 border border-sky-400/35 text-[11px] text-sky-200 hover:bg-[#13161c] cursor-pointer"
            >
              <Sparkles className="w-3 h-3 text-sky-400 shrink-0" />
              <span className="font-semibold">
                Coach: {liveCoachHint.recommended.label}
              </span>
              <span className="text-sky-300/80 tabular-nums">
                ({liveCoachHint.equityPct}% eq)
              </span>
            </button>
          )}

          {/* Showdown / Result Overlay Strip */}
          {showFinalShowdown && hand.result && (
            <div className="w-full max-w-md mt-0.5 rounded-2xl bg-[#13161c]/92 border border-white/15 px-3 py-2 flex items-center justify-between gap-2 animate-sheet-up">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`text-xs sm:text-sm font-black tabular-nums ${
                      isSplit
                        ? 'text-amber-300'
                        : heroWon
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                    }`}
                  >
                    {isSplit
                      ? 'Split Pot'
                      : `${heroNetBB >= 0 ? '+' : ''}${heroNetBB.toFixed(1)} bb`}
                  </span>
                  <span className="text-xs text-slate-300 truncate">{hand.result.summary}</span>
                </div>
              </div>
              {canReviewHand && onReviewCurrentHand && (
                <button
                  type="button"
                  onClick={onReviewCurrentHand}
                  className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white cursor-pointer"
                >
                  <History className="w-3 h-3 text-[#f5c430]" />
                  Review
                </button>
              )}
            </div>
          )}
        </div>

        {/* Hero Seat (Bottom) */}
        <div className="flex flex-col items-center gap-1 z-10">
          <div className="h-5 flex items-center gap-2">
            {hero.streetBet > 0 && !hand.result && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#f5c430]/20 text-[#f5c430] border border-[#f5c430]/35 tabular-nums">
                In {formatAmount(hero.streetBet, bb, displayBB)}
              </span>
            )}
            {heroHandCtx && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#1c2029] text-emerald-300 border border-white/10">
                {heroHandCtx.label}
                {heroHandCtx.drawType !== 'none' && visibleBoard.length < 5
                  ? ` · ${heroHandCtx.drawType.replace(/_/g, ' ')}`
                  : ''}
              </span>
            )}
            {hero.lastActionLabel && !isHeroTurn && !hand.result && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white/10 text-slate-300">
                {hero.lastActionLabel}
              </span>
            )}
          </div>

          <div
            className={`flex items-center gap-3 px-3.5 py-1.5 rounded-2xl border transition-colors ${
              isHeroTurn
                ? 'bg-[#222836] border-[#f5c430]/80 shadow-[0_0_20px_rgba(245,196,48,0.18)]'
                : 'bg-[#1c2029]/95 border-white/10'
            }`}
          >
            <div className="flex items-center gap-1.5">
              {hero.holeCards ? (
                <>
                  <PlayingCard
                    card={hero.holeCards[0]}
                    size="hero"
                    fourColor={fourColor}
                    highlight={showFinalShowdown && isShowdown && heroWon && winningCardSet.has(hero.holeCards[0])}
                    dimmed={showFinalShowdown && isShowdown && !winningCardSet.has(hero.holeCards[0])}
                  />
                  <PlayingCard
                    card={hero.holeCards[1]}
                    size="hero"
                    fourColor={fourColor}
                    highlight={showFinalShowdown && isShowdown && heroWon && winningCardSet.has(hero.holeCards[1])}
                    dimmed={showFinalShowdown && isShowdown && !winningCardSet.has(hero.holeCards[1])}
                  />
                </>
              ) : (
                <>
                  <PlayingCard faceDown size="hero" noAnimate />
                  <PlayingCard faceDown size="hero" noAnimate />
                </>
              )}
            </div>

            <div className="leading-tight min-w-[82px]">
              <div className="flex items-center gap-1.5">
                <span className="text-xs sm:text-sm font-bold text-white">{hero.name}</span>
                {hand.buttonSeat === heroSeat && (
                  <span
                    title="Dealer / Small Blind"
                    className="w-5 h-5 rounded-full bg-[#f5c430] text-[#13161c] text-[10px] font-black flex items-center justify-center shrink-0 shadow"
                  >
                    D
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-sm sm:text-base font-black text-[#f5c430] tabular-nums">
                  {formatAmount(hero.stack, bb, displayBB)}
                </span>
                {runoutEquity && (
                  <span
                    className={`text-[10px] font-black px-1.5 py-0.2 rounded-full tabular-nums ${
                      runoutEquity.heroPct >= 50
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {runoutEquity.heroPct}%
                  </span>
                )}
              </div>
              <div className="text-[10px] text-slate-400 font-medium">
                {hand.buttonSeat === heroSeat ? 'BTN · SB (IP)' : 'BB (OOP)'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Ergonomic Action Bar */}
      <div className="shrink-0 pt-1 pb-0.5">
        {isSpectator ? (
          <div className="max-w-xl mx-auto rounded-xl bg-[#1c2029] border border-amber-400/35 px-3 py-2.5 text-center text-xs font-semibold text-amber-200">
            Spectating — both seats are occupied (hole cards stay hidden until showdown).
          </div>
        ) : hand.result ? (
          <div className="flex items-center gap-2 max-w-xl mx-auto">
            {isRunningOut ? (
              <button
                type="button"
                onClick={() => setRevealCount(5)}
                className="flex-1 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-bold text-xs sm:text-sm cursor-pointer"
              >
                Running All-In Board... (Tap to Reveal)
              </button>
            ) : (
              <>
                {extraPostHandActions}
                {onOpenInSpotLab && hero.holeCards && (
                  <button
                    type="button"
                    onClick={onOpenInSpotLab}
                    className="px-3 py-2.5 sm:py-3 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 font-bold text-xs flex items-center gap-1 cursor-pointer shrink-0"
                    title="Open this hand in Spot Lab 13x13 CFR+ Solver"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Spot Lab</span>
                  </button>
                )}
                {matchWinner !== null ? (
                  <button
                    type="button"
                    onClick={onRematch ?? onNextHand}
                    className="flex-1 py-2.5 sm:py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg cursor-pointer"
                  >
                    <Trophy className="w-4 h-4" />
                    {matchWinner === heroSeat ? 'You Won! ' : 'Opponent Won — '}
                    Rematch
                    <RotateCcw className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onNextHand}
                    className="flex-1 py-2.5 sm:py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg cursor-pointer"
                  >
                    Deal Next Hand
                    <ChevronRight className="w-4 h-4" />
                    <span className="hidden sm:inline text-[10px] font-bold px-1.5 py-0.5 rounded bg-black/15 ml-1">
                      Space
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="max-w-xl mx-auto flex flex-col gap-1.5">
            {isHeroTurn && (legal.canBet || legal.canRaise) && (
              <div className="bg-[#1c2029] border border-white/10 rounded-xl px-2.5 py-1.5 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  <div className="flex items-center gap-1 flex-wrap">
                    {presets.map((p) => {
                      const active = Math.abs(betTarget - p.amount) < 0.05;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => setBetTarget(p.amount)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#f5c430] text-[#13161c]'
                              : 'bg-white/8 text-slate-200 hover:bg-white/15'
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                  <span className="text-xs font-black text-[#f5c430] tabular-nums">
                    {formatAmount(betTarget, bb, displayBB)}
                  </span>
                </div>

                {legal.maxRaiseTo > legal.minRaiseTo && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => stepBet(-sliderStep)}
                      className="p-1 rounded-lg bg-white/8 hover:bg-white/15 text-slate-200 cursor-pointer"
                      aria-label="Decrease bet"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="range"
                      className="bet-slider flex-1"
                      min={legal.minRaiseTo}
                      max={legal.maxRaiseTo}
                      step={sliderStep}
                      value={betTarget}
                      onChange={(e) => setBetTarget(roundChips(Number(e.target.value)))}
                    />
                    <button
                      type="button"
                      onClick={() => stepBet(sliderStep)}
                      className="p-1 rounded-lg bg-white/8 hover:bg-white/15 text-slate-200 cursor-pointer"
                      aria-label="Increase bet"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-1.5 sm:gap-2">
              {showRngPill && isHeroTurn && (
                <button
                  type="button"
                  onClick={() => setRngRoll(Math.floor(Math.random() * 100) + 1)}
                  title="Mixed-Strategy RNG Roll (1-100) — tap to reroll"
                  className="px-2 py-2.5 sm:py-3 rounded-xl bg-[#1c2029] hover:bg-white/10 border border-purple-400/35 text-purple-200 font-black text-xs flex items-center gap-1 shrink-0 tabular-nums cursor-pointer"
                >
                  <Dices className="w-3.5 h-3.5 text-purple-300" />
                  <span>{rngRoll}</span>
                </button>
              )}

              {showCoachButton && onOpenCoach && (
                <button
                  type="button"
                  onClick={onOpenCoach}
                  disabled={!isHeroTurn}
                  title="Open Live GTO & Exploitative Coach"
                  className="px-2.5 sm:px-3 py-2.5 sm:py-3 rounded-xl bg-[#1c2029] hover:bg-[#252b38] disabled:opacity-40 border border-sky-400/35 text-sky-300 font-bold text-xs flex items-center gap-1 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Brain className="w-4 h-4" />
                  <span className="hidden sm:inline">Coach</span>
                </button>
              )}

              <button
                type="button"
                disabled={!isHeroTurn || !legal.canFold}
                onClick={() => fireAction({ type: 'fold' })}
                className="flex-1 py-2.5 sm:py-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-35 border border-rose-500/40 text-rose-300 font-bold text-xs sm:text-sm flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed"
              >
                Fold
                <span className="hidden sm:inline text-[10px] opacity-60 ml-0.5">F</span>
              </button>

              <button
                type="button"
                disabled={!isHeroTurn || (!legal.canCheck && !legal.canCall)}
                onClick={() => fireAction({ type: legal.canCheck ? 'check' : 'call' })}
                className="flex-[1.2] py-2.5 sm:py-3 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-35 border border-emerald-400/45 text-emerald-200 font-bold text-xs sm:text-sm flex items-center justify-center gap-1 tabular-nums cursor-pointer disabled:cursor-not-allowed"
              >
                {legal.canCheck
                  ? 'Check'
                  : legal.canCall
                    ? `Call ${formatAmount(legal.callAmount, bb, displayBB)}`
                    : 'Check'}
                <span className="hidden sm:inline text-[10px] opacity-60 ml-0.5">C</span>
              </button>

              <button
                type="button"
                disabled={!isHeroTurn || (!legal.canBet && !legal.canRaise)}
                onClick={() =>
                  fireAction({
                    type:
                      betTarget >= legal.maxRaiseTo
                        ? 'all_in'
                        : legal.canBet
                          ? 'bet'
                          : 'raise',
                    amount: betTarget,
                  })
                }
                className="flex-[1.4] py-2.5 sm:py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] disabled:opacity-35 text-[#13161c] font-black text-xs sm:text-sm flex items-center justify-center gap-1 tabular-nums shadow cursor-pointer disabled:cursor-not-allowed"
              >
                {betTarget >= legal.maxRaiseTo && (legal.canBet || legal.canRaise)
                  ? `All-In ${formatAmount(legal.maxRaiseTo, bb, displayBB)}`
                  : legal.canBet
                    ? `Bet ${formatAmount(betTarget, bb, displayBB)}`
                    : legal.canRaise
                      ? `Raise ${formatAmount(betTarget, bb, displayBB)}`
                      : 'Raise'}
                <span className="hidden sm:inline text-[10px] opacity-60 ml-0.5">R</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
