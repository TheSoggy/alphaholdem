import React, { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  ChevronRight,
  History,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Trophy,
} from 'lucide-react';
import type { CoachAnalysis } from '../engine/coach';
import { analyzeHandContext } from '../engine/equity';
import { getLegalActions, otherSeat, roundChips } from '../engine/game';
import type { HandState, PlayerAction, SeatIndex } from '../engine/types';
import { PlayingCard } from './PlayingCard';

interface PokerTableProps {
  hand: HandState;
  heroSeat: SeatIndex;
  fourColor: boolean;
  displayBB: boolean;
  opponentSubtitle?: string;
  isOpponentThinking?: boolean;
  canReviewHand?: boolean;
  showCoachButton?: boolean;
  liveCoachHint?: CoachAnalysis | null;
  matchWinner?: SeatIndex | null;
  onAction: (action: PlayerAction) => void;
  onNextHand: () => void;
  onRematch?: () => void;
  onOpenCoach?: () => void;
  onReviewCurrentHand?: () => void;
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
  opponentSubtitle,
  isOpponentThinking = false,
  canReviewHand = false,
  showCoachButton = true,
  liveCoachHint,
  matchWinner = null,
  onAction,
  onNextHand,
  onRematch,
  onOpenCoach,
  onReviewCurrentHand,
}) => {
  const villainSeat = otherSeat(heroSeat);
  const hero = hand.players[heroSeat];
  const villain = hand.players[villainSeat];
  const isHeroTurn = !hand.result && hand.toAct === heroSeat;
  const legal = useMemo(() => getLegalActions(hand, heroSeat), [hand, heroSeat]);
  const bb = hand.bigBlind;

  // Bet/raise target total (streetTotal)
  const [betTarget, setBetTarget] = useState<number>(legal.minRaiseTo);

  useEffect(() => {
    if (legal.canBet || legal.canRaise) {
      // Sensible default sizing: 2.5x open preflop, 50% pot postflop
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

  // Quick sizing presets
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
    } else {
      if (legal.canBet) {
        pushUnique('33%', hand.pot * 0.33);
        pushUnique('50%', hand.pot * 0.5);
        pushUnique('75%', hand.pot * 0.75);
        pushUnique('Pot', hand.pot);
        pushUnique('All-In', legal.maxRaiseTo);
      } else {
        pushUnique('Min', legal.minRaiseTo);
        pushUnique('2.5x', hand.currentBet * 2.5);
        pushUnique('Pot', hand.pot + hand.currentBet * 2);
        pushUnique('All-In', legal.maxRaiseTo);
      }
    }
    return list;
  }, [hand.street, hand.pot, hand.currentBet, legal, bb]);

  // Desktop keyboard shortcuts (F, C, R, A, Space/Enter)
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
        if ((key === ' ' || key === 'enter') && matchWinner === null) {
          e.preventDefault();
          onNextHand();
        }
        return;
      }
      if (!isHeroTurn) return;
      if (key === 'f' && legal.canFold) {
        e.preventDefault();
        onAction({ type: 'fold' });
      } else if (key === 'c') {
        if (legal.canCheck) {
          e.preventDefault();
          onAction({ type: 'check' });
        } else if (legal.canCall) {
          e.preventDefault();
          onAction({ type: 'call' });
        }
      } else if (key === 'r' && (legal.canBet || legal.canRaise)) {
        e.preventDefault();
        onAction({
          type: betTarget >= legal.maxRaiseTo ? 'all_in' : legal.canBet ? 'bet' : 'raise',
          amount: betTarget,
        });
      } else if (key === 'a' && (legal.canBet || legal.canRaise)) {
        e.preventDefault();
        onAction({ type: 'all_in', amount: legal.maxRaiseTo });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hand.result, isHeroTurn, legal, betTarget, matchWinner, onAction, onNextHand]);

  const heroHandCtx = useMemo(() => {
    if (!hero.holeCards) return null;
    return analyzeHandContext(hero.holeCards, hand.board);
  }, [hero.holeCards, hand.board]);

  const winningCardSet = useMemo(
    () => new Set(hand.result?.winningCards ?? []),
    [hand.result],
  );
  const isShowdown = hand.result?.reason === 'showdown';
  const revealVillainCards = isShowdown && villain.holeCards !== null;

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
    <div className="flex-1 min-h-0 flex flex-col justify-between max-w-4xl w-full mx-auto px-2 sm:px-4 pt-1.5 pb-1">
      {/* Main Felt Arena */}
      <div className="flex-1 min-h-0 flex flex-col justify-between py-1 sm:py-2 relative">
        {/* Opponent Seat (Top) */}
        <div className="flex flex-col items-center gap-1.5 z-10">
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
                <div className="text-xs font-bold text-[#f5c430] tabular-nums">
                  {formatAmount(villain.stack, bb, displayBB)}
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
                    highlight={winningCardSet.has(villain.holeCards[0]) && !heroWon}
                    dimmed={isShowdown && !winningCardSet.has(villain.holeCards[0])}
                  />
                  <PlayingCard
                    card={villain.holeCards[1]}
                    size="villain"
                    fourColor={fourColor}
                    highlight={winningCardSet.has(villain.holeCards[1]) && !heroWon}
                    dimmed={isShowdown && !winningCardSet.has(villain.holeCards[1])}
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
                {isShowdown && hand.result?.evaluations[villainSeat] && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-black/40 text-slate-200 border border-white/10">
                    {hand.result.evaluations[villainSeat]!.label}
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Center Felt Table */}
        <div className="felt-oval relative mx-auto w-full max-w-2xl rounded-[44px] sm:rounded-[84px] border border-white/12 px-3 sm:px-8 py-4 sm:py-6 my-1 flex flex-col items-center justify-center gap-2.5 sm:gap-3.5">
          {/* Top info pill: Hand #, Blinds, Street, SPR */}
          <div className="flex items-center flex-wrap justify-center gap-1.5 text-[10px] sm:text-xs font-semibold text-emerald-100/75">
            <span className="px-2 py-0.5 rounded-full bg-black/30">
              Hand #{hand.handNumber}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-black/30 tabular-nums">
              {hand.smallBlind}/{hand.bigBlind}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-black/30 uppercase tracking-wider text-emerald-200">
              {hand.street}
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

          {/* 5 Community Board Cards */}
          <div className="flex items-center justify-center gap-1.5 sm:gap-2.5">
            {[0, 1, 2, 3, 4].map((idx) => {
              const card = hand.board[idx];
              if (card === undefined) {
                return <PlayingCard key={`empty-${idx}`} emptySlot size="board" />;
              }
              return (
                <PlayingCard
                  key={`b-${card}`}
                  card={card}
                  size="board"
                  fourColor={fourColor}
                  highlight={isShowdown && winningCardSet.has(card)}
                  dimmed={isShowdown && !winningCardSet.has(card)}
                />
              );
            })}
          </div>

          {/* Live Coach Inline Hint Pill (optional) */}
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
          {hand.result && (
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
        <div className="flex flex-col items-center gap-1.5 z-10">
          {/* Hero current street bet / hand strength pill */}
          <div className="h-5 flex items-center gap-2">
            {hero.streetBet > 0 && !hand.result && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#f5c430]/20 text-[#f5c430] border border-[#f5c430]/35 tabular-nums">
                In {formatAmount(hero.streetBet, bb, displayBB)}
              </span>
            )}
            {heroHandCtx && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#1c2029] text-emerald-300 border border-white/10">
                {heroHandCtx.label}
                {heroHandCtx.drawType !== 'none' && hand.board.length < 5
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
            {/* Hero Hole Cards */}
            <div className="flex items-center gap-1.5">
              {hero.holeCards ? (
                <>
                  <PlayingCard
                    card={hero.holeCards[0]}
                    size="hero"
                    fourColor={fourColor}
                    highlight={isShowdown && heroWon && winningCardSet.has(hero.holeCards[0])}
                    dimmed={isShowdown && !winningCardSet.has(hero.holeCards[0])}
                  />
                  <PlayingCard
                    card={hero.holeCards[1]}
                    size="hero"
                    fourColor={fourColor}
                    highlight={isShowdown && heroWon && winningCardSet.has(hero.holeCards[1])}
                    dimmed={isShowdown && !winningCardSet.has(hero.holeCards[1])}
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
              <div className="text-sm sm:text-base font-black text-[#f5c430] tabular-nums mt-0.5">
                {formatAmount(hero.stack, bb, displayBB)}
              </div>
              <div className="text-[10px] text-slate-400 font-medium">
                {hand.buttonSeat === heroSeat ? 'BTN · SB (IP)' : 'BB (OOP)'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Ergonomic Action Bar */}
      <div className="safe-bottom shrink-0 pt-1.5">
        {hand.result ? (
          <div className="flex items-center gap-2 max-w-xl mx-auto">
            {matchWinner !== null ? (
              <button
                type="button"
                onClick={onRematch ?? onNextHand}
                className="flex-1 py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-2 shadow-lg cursor-pointer"
              >
                <Trophy className="w-4 h-4" />
                {matchWinner === heroSeat ? 'You Won the Match! ' : 'Opponent Won — '}
                Play Rematch
                <RotateCcw className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onNextHand}
                className="flex-1 py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-1.5 shadow-lg cursor-pointer"
              >
                Deal Next Hand
                <ChevronRight className="w-4 h-4" />
                <span className="hidden sm:inline text-[10px] font-bold px-1.5 py-0.5 rounded bg-black/15 ml-1">
                  Space
                </span>
              </button>
            )}
          </div>
        ) : (
          <div className="max-w-xl mx-auto flex flex-col gap-1.5">
            {/* Bet Sizing Controls (shown when hero can bet/raise) */}
            {isHeroTurn && (legal.canBet || legal.canRaise) && (
              <div className="bg-[#1c2029] border border-white/10 rounded-xl px-2.5 py-1.5 flex flex-col gap-1.5">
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

            {/* Primary Action Buttons */}
            <div className="flex items-center gap-1.5 sm:gap-2">
              {showCoachButton && onOpenCoach && (
                <button
                  type="button"
                  onClick={onOpenCoach}
                  disabled={!isHeroTurn}
                  title="Open GTO Coach Analysis"
                  className="px-2.5 sm:px-3 py-3 rounded-xl bg-[#1c2029] hover:bg-[#252b38] disabled:opacity-40 border border-sky-400/35 text-sky-300 font-bold text-xs flex items-center gap-1 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Brain className="w-4 h-4" />
                  <span className="hidden sm:inline">Coach</span>
                </button>
              )}

              {/* Fold */}
              <button
                type="button"
                disabled={!isHeroTurn || !legal.canFold}
                onClick={() => onAction({ type: 'fold' })}
                className="flex-1 py-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-35 border border-rose-500/40 text-rose-300 font-bold text-xs sm:text-sm flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed"
              >
                Fold
                <span className="hidden sm:inline text-[10px] opacity-60 ml-0.5">F</span>
              </button>

              {/* Check or Call */}
              <button
                type="button"
                disabled={!isHeroTurn || (!legal.canCheck && !legal.canCall)}
                onClick={() => onAction({ type: legal.canCheck ? 'check' : 'call' })}
                className="flex-[1.2] py-3 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-35 border border-emerald-400/45 text-emerald-200 font-bold text-xs sm:text-sm flex items-center justify-center gap-1 tabular-nums cursor-pointer disabled:cursor-not-allowed"
              >
                {legal.canCheck
                  ? 'Check'
                  : legal.canCall
                    ? `Call ${formatAmount(legal.callAmount, bb, displayBB)}`
                    : 'Check'}
                <span className="hidden sm:inline text-[10px] opacity-60 ml-0.5">C</span>
              </button>

              {/* Bet / Raise / All-In */}
              <button
                type="button"
                disabled={!isHeroTurn || (!legal.canBet && !legal.canRaise)}
                onClick={() =>
                  onAction({
                    type:
                      betTarget >= legal.maxRaiseTo
                        ? 'all_in'
                        : legal.canBet
                          ? 'bet'
                          : 'raise',
                    amount: betTarget,
                  })
                }
                className="flex-[1.4] py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] disabled:opacity-35 text-[#13161c] font-black text-xs sm:text-sm flex items-center justify-center gap-1 tabular-nums shadow cursor-pointer disabled:cursor-not-allowed"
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
