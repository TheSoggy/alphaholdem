import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Brain, ChevronRight, Dices, Minus, Plus, RotateCcw, Users } from 'lucide-react';
import {
  applyMultiAction,
  chooseMultiwayBotAction,
  computeMultiwayEquity,
  createMultiHand,
  getMultiwayLegalActions,
  SIX_MAX_AI_ROSTER,
} from '../engine/multiway';
import type { MultiHandState, MultiPersona } from '../engine/multiway';
import { roundChips } from '../engine/game';
import type { PlayerAction } from '../engine/types';
import { triggerHaptic } from '../utils/haptics';
import { playSound } from '../utils/sound';
import { PlayingCard } from './PlayingCard';
import { formatAmount } from './PokerTable';

interface SixMaxTableProps {
  playerName: string;
  startingBB: 25 | 50 | 100 | 200;
  fourColor: boolean;
  displayBB: boolean;
  soundEnabled: boolean;
  betPresets: [number, number, number];
  showRngPill: boolean;
  autoTopUp: boolean;
  bbAnte?: boolean;
  straddleEnabled?: boolean;
  bombPotEvery?: 0 | 5 | 10;
}

const PERSONA_BADGE_STYLE: Record<MultiPersona, string> = {
  human: 'bg-[#f5c430]/20 text-[#f5c430]',
  gto: 'bg-sky-500/20 text-sky-300',
  nit: 'bg-slate-500/25 text-slate-300',
  station: 'bg-emerald-500/20 text-emerald-300',
  lag: 'bg-amber-500/20 text-amber-300',
  maniac: 'bg-rose-500/20 text-rose-300',
};

function makeInitialSixMax(
  playerName: string,
  startingBB: number,
  bbAnte = false,
  straddle = false,
): MultiHandState {
  const stack = startingBB * 2;
  return createMultiHand({
    handNumber: 1,
    smallBlind: 1,
    bigBlind: 2,
    buttonSeat: 0,
    bbAnte,
    straddle,
    players: [
      { name: playerName.trim() || 'Hero', persona: 'human', stack },
      ...SIX_MAX_AI_ROSTER.map((r) => ({ name: r.name, persona: r.persona, stack })),
    ],
  });
}

export const SixMaxTable: React.FC<SixMaxTableProps> = ({
  playerName,
  startingBB,
  fourColor,
  displayBB,
  soundEnabled,
  betPresets,
  showRngPill,
  autoTopUp,
  bbAnte = false,
  straddleEnabled = false,
  bombPotEvery = 0,
}) => {
  const [hand, setHand] = useState<MultiHandState>(() =>
    makeInitialSixMax(playerName, startingBB, bbAnte, straddleEnabled),
  );
  const [rngRoll, setRngRoll] = useState<number>(() => Math.floor(Math.random() * 100) + 1);
  const [coachOn, setCoachOn] = useState(false);
  const [sessionStats, setSessionStats] = useState({ hands: 0, netBB: 0 });
  const lastCountedHandRef = useRef<number>(0);

  // TV-style All-In Runout reveal for multiway showdowns
  const [revealCount, setRevealCount] = useState<number>(0);
  const animatedHandRef = useRef<number>(0);

  const hero = hand.players[0];
  const isHeroTurn = !hand.result && hand.toAct === 0;
  const legal = useMemo(() => getMultiwayLegalActions(hand, 0), [hand]);
  const bb = hand.bigBlind;

  // Track 6-Max session P&L
  useEffect(() => {
    if (!hand.result || lastCountedHandRef.current === hand.handNumber) return;
    lastCountedHandRef.current = hand.handNumber;
    const delta = Math.round(((hand.result.netChips[0] ?? 0) / bb) * 10) / 10;
    setSessionStats((prev) => ({
      hands: prev.hands + 1,
      netBB: Math.round((prev.netBB + delta) * 10) / 10,
    }));
  }, [hand.result, hand.handNumber, bb]);

  // Animate TV-style street-by-street runout if showdown had early all-in
  useEffect(() => {
    if (!hand.result || hand.result.reason !== 'showdown') {
      setRevealCount(hand.board.length);
      return;
    }
    if (animatedHandRef.current === hand.handNumber) return;
    const lastDec = [...hand.actions]
      .reverse()
      .find((a) => a.type !== 'post_sb' && a.type !== 'post_bb');
    const st = lastDec?.street ?? 'river';
    const startLen = st === 'preflop' ? 0 : st === 'flop' ? 3 : st === 'turn' ? 4 : 5;
    if (startLen >= 5) {
      setRevealCount(5);
      return;
    }
    animatedHandRef.current = hand.handNumber;
    const steps = startLen === 0 ? [0, 3, 4, 5] : startLen === 3 ? [3, 4, 5] : [4, 5];
    setRevealCount(steps[0]);
    const timers = steps.slice(1).map((n, idx) =>
      window.setTimeout(() => setRevealCount(n), (idx + 1) * 750),
    );
    return () => timers.forEach(clearTimeout);
  }, [hand.result, hand.handNumber, hand.actions, hand.board.length]);

  const liveCoach = useMemo(() => {
    if (!coachOn || !isHeroTurn || !hero.holeCards) return null;
    const activeOpps = hand.players.filter((x) => !x.folded && x.seat !== 0).length;
    const eq = computeMultiwayEquity(hero.holeCards, hand.board, activeOpps, 320);
    const potOdds =
      legal.callAmount > 0 ? legal.callAmount / Math.max(1, hand.pot + legal.callAmount) : 0;
    const rec = chooseMultiwayBotAction({
      ...hand,
      players: hand.players.map((p) => (p.seat === 0 ? { ...p, persona: 'gto' } : p)),
    });
    const recLabel =
      rec.type === 'bet' || rec.type === 'raise' || rec.type === 'all_in'
        ? `${rec.type === 'all_in' ? 'All-In' : rec.type === 'bet' ? 'Bet' : 'Raise'} ${formatAmount(rec.amount ?? legal.minRaiseTo, bb, displayBB)}`
        : rec.type.toUpperCase();
    return {
      eqPct: Math.round(eq * 100),
      potOddsPct: Math.round(potOdds * 100),
      activeOpps,
      recLabel,
    };
  }, [coachOn, isHeroTurn, hero.holeCards, hand, legal, bb, displayBB]);

  const visibleBoard = hand.board.slice(0, revealCount);

  const [betTarget, setBetTarget] = useState<number>(legal.minRaiseTo || bb * 2);

  useEffect(() => {
    if (isHeroTurn) {
      setBetTarget(legal.minRaiseTo || bb * 2);
      setRngRoll(Math.floor(Math.random() * 100) + 1);
    }
  }, [isHeroTurn, hand.handNumber, hand.actions.length, legal.minRaiseTo, bb]);

  // Step AI seats automatically with crisp pacing
  useEffect(() => {
    if (hand.result || hand.toAct === null || hand.toAct === 0) return;
    const timer = window.setTimeout(() => {
      setHand((cur) => {
        if (cur.result || cur.toAct === null || cur.toAct === 0) return cur;
        const act = chooseMultiwayBotAction(cur);
        if (act.type === 'fold') playSound('fold', soundEnabled);
        else if (act.type === 'check') playSound('check', soundEnabled);
        else if (act.type === 'all_in') playSound('all_in', soundEnabled);
        else playSound('chip', soundEnabled);
        return applyMultiAction(cur, act);
      });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [hand, soundEnabled]);

  const handleHeroAction = (act: PlayerAction) => {
    if (!isHeroTurn) return;
    triggerHaptic(act.type === 'all_in' ? 'heavy' : act.type === 'fold' ? 'light' : 'medium');
    if (act.type === 'fold') playSound('fold', soundEnabled);
    else if (act.type === 'check') playSound('check', soundEnabled);
    else if (act.type === 'all_in') playSound('all_in', soundEnabled);
    else playSound('chip', soundEnabled);
    setHand((cur) => applyMultiAction(cur, act));
  };

  const handleNextHand = () => {
    playSound('deal', soundEnabled);
    const startStack = startingBB * 2;
    setHand((cur) => {
      const nextNum = cur.handNumber + 1;
      const isBomb = bombPotEvery > 0 && nextNum % bombPotEvery === 0;
      const nextPlayers = cur.players.map((p) => ({
        name: p.seat === 0 ? playerName.trim() || 'Hero' : p.name,
        persona: p.persona,
        stack:
          p.stack <= bb * 2 || (autoTopUp && p.stack < startStack)
            ? startStack
            : p.stack,
      }));
      return createMultiHand({
        handNumber: nextNum,
        smallBlind: 1,
        bigBlind: 2,
        buttonSeat: (cur.buttonSeat + 1) % nextPlayers.length,
        bbAnte,
        straddle: straddleEnabled,
        bombPot: isBomb,
        players: nextPlayers,
      });
    });
  };

  const handleResetMatch = () => {
    playSound('deal', soundEnabled);
    setHand(makeInitialSixMax(playerName, startingBB, bbAnte, straddleEnabled));
  };

  const presets = useMemo(() => {
    const out: { label: string; amount: number }[] = [];
    const push = (label: string, raw: number) => {
      const clamped = roundChips(Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, raw)));
      if (!out.some((x) => Math.abs(x.amount - clamped) < 0.05)) {
        out.push({ label, amount: clamped });
      }
    };
    if (hand.street === 'preflop') {
      push('2.5x', Math.max(bb * 2.5, hand.currentBet * 2.5));
      push('3x', Math.max(bb * 3, hand.currentBet * 3));
      push('All-In', legal.maxRaiseTo);
    } else if (legal.canBet) {
      for (const pct of betPresets) push(`${pct}%`, hand.pot * (pct / 100));
      push('All-In', legal.maxRaiseTo);
    } else {
      push('Min', legal.minRaiseTo);
      push('2.5x', hand.currentBet * 2.5);
      push('All-In', legal.maxRaiseTo);
    }
    return out;
  }, [hand.street, hand.pot, hand.currentBet, legal, bb, betPresets]);

  // Desktop hotkeys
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
      const k = e.key.toLowerCase();
      if (hand.result && (k === ' ' || k === 'enter')) {
        e.preventDefault();
        handleNextHand();
        return;
      }
      if (!isHeroTurn) return;
      if (k === 'f' && legal.canFold) {
        e.preventDefault();
        handleHeroAction({ type: 'fold' });
      } else if (k === 'c' && (legal.canCheck || legal.canCall)) {
        e.preventDefault();
        handleHeroAction({ type: legal.canCheck ? 'check' : 'call' });
      } else if (k === 'r' && (legal.canBet || legal.canRaise)) {
        e.preventDefault();
        handleHeroAction({
          type: betTarget >= legal.maxRaiseTo ? 'all_in' : legal.canBet ? 'bet' : 'raise',
          amount: betTarget,
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hand.result, isHeroTurn, legal, betTarget]);

  const villains = hand.players.slice(1); // seats 1..5 arranged around top/sides

  return (
    <div className="flex-1 min-h-0 flex flex-col justify-between px-2 sm:px-4 py-1.5 max-w-5xl w-full mx-auto">
      {/* Top 6-Max Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
          <Users className="w-3.5 h-3.5 text-[#f5c430]" />
          <span>6-Max Cash · #{hand.handNumber}</span>
          <span
            className={`px-2 py-0.5 rounded-md text-[11px] font-black tabular-nums ${
              sessionStats.netBB >= 0
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            {sessionStats.netBB >= 0 ? '+' : ''}
            {sessionStats.netBB.toFixed(1)}bb ({sessionStats.hands}h)
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCoachOn((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-bold cursor-pointer ${
              coachOn
                ? 'bg-sky-500/25 border-sky-400/50 text-sky-200'
                : 'bg-[#1c2029] border-white/10 text-slate-300 hover:text-white'
            }`}
          >
            <Brain className="w-3 h-3" /> Live Coach
          </button>
          <button
            type="button"
            onClick={handleResetMatch}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/10 text-[11px] font-bold text-slate-300 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Reset
          </button>
        </div>
      </div>

      {/* Live Multiway Coach Banner */}
      {liveCoach && (
        <div className="mb-1 px-3 py-1.5 rounded-xl bg-sky-500/15 border border-sky-400/35 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-sky-200 flex items-center gap-1.5">
            <Brain className="w-3.5 h-3.5 text-sky-300" />
            6-Max Coach: <strong className="text-[#f5c430]">{liveCoach.recLabel}</strong>
          </span>
          <span className="text-slate-200 tabular-nums">
            {liveCoach.activeOpps + 1}-way Equity: <strong className="text-emerald-300">{liveCoach.eqPct}%</strong>
            {liveCoach.potOddsPct > 0 ? ` · Pot Odds: ${liveCoach.potOddsPct}%` : ''}
          </span>
        </div>
      )}

      {/* Oval 6-Max Felt */}
      <div className="flex-1 min-h-0 flex flex-col justify-between felt-oval rounded-[36px] border border-white/12 p-2.5 sm:p-4 relative overflow-hidden">
        {/* 5 AI Opponents Grid around upper arc */}
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5 z-10">
          {villains.map((v) => {
            const isTurn = !hand.result && hand.toAct === v.seat;
            const showCards = Boolean(hand.result?.reason === 'showdown' && !v.folded && v.holeCards);
            const won = hand.result?.winners.includes(v.seat);
            return (
              <div
                key={v.seat}
                className={`rounded-xl px-2 py-1.5 border transition-all ${
                  v.folded
                    ? 'bg-[#13161c]/55 border-white/6 opacity-50'
                    : won
                      ? 'bg-emerald-500/20 border-emerald-400/70'
                      : isTurn
                        ? 'bg-[#222836] border-[#f5c430] shadow-[0_0_12px_rgba(245,196,48,0.22)]'
                        : 'bg-[#1c2029]/90 border-white/10'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-bold text-white truncate">{v.name}</span>
                  <span
                    className={`px-1 py-0.2 rounded text-[9px] font-black ${
                      v.position === 'BTN'
                        ? 'bg-[#f5c430] text-[#13161c]'
                        : PERSONA_BADGE_STYLE[v.persona]
                    }`}
                  >
                    {v.position}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1 mt-1">
                  <span className="text-xs font-black text-[#f5c430] tabular-nums">
                    {formatAmount(v.stack, bb, displayBB)}
                  </span>
                  <div className="flex gap-0.5">
                    {showCards && v.holeCards ? (
                      <>
                        <PlayingCard card={v.holeCards[0]} size="sm" fourColor={fourColor} noAnimate />
                        <PlayingCard card={v.holeCards[1]} size="sm" fourColor={fourColor} noAnimate />
                      </>
                    ) : !v.folded ? (
                      <>
                        <div className="w-4 h-5 rounded-[3px] bg-sky-900 border border-sky-400/40" />
                        <div className="w-4 h-5 rounded-[3px] bg-sky-900 border border-sky-400/40" />
                      </>
                    ) : null}
                  </div>
                </div>
                <div className="h-3.5 mt-0.5 flex items-center justify-between text-[9px]">
                  <span className="text-slate-300 font-semibold truncate">
                    {v.lastActionLabel ?? (v.folded ? 'Folded' : v.persona.toUpperCase())}
                  </span>
                  {v.streetBet > 0 && !hand.result && (
                    <span className="text-amber-300 font-bold tabular-nums">
                      {formatAmount(v.streetBet, bb, displayBB)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Center Pot + Community Board */}
        <div className="flex flex-col items-center justify-center gap-2 my-2 z-10">
          <div className="flex items-center flex-wrap justify-center gap-1.5">
            <span className="px-3 py-1 rounded-full bg-black/45 border border-[#f5c430]/40 text-xs sm:text-sm font-black text-[#f5c430] tabular-nums">
              Pot {formatAmount(hand.pot, bb, displayBB)}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-black/35 text-[10px] font-bold uppercase text-slate-300">
              {hand.street}
            </span>
            {bombPotEvery > 0 && hand.handNumber % bombPotEvery === 0 && (
              <span className="px-2 py-0.5 rounded-full bg-rose-500/30 border border-rose-400/50 text-[10px] font-black text-rose-200">
                💣 Bomb Pot
              </span>
            )}
            {bbAnte && !(bombPotEvery > 0 && hand.handNumber % bombPotEvery === 0) && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/35 text-[10px] font-bold text-amber-200">
                BB Ante
              </span>
            )}
            {straddleEnabled && !(bombPotEvery > 0 && hand.handNumber % bombPotEvery === 0) && (
              <span className="px-2 py-0.5 rounded-full bg-purple-500/25 border border-purple-400/40 text-[10px] font-bold text-purple-200">
                2x Straddle
              </span>
            )}
          </div>

          <div className="flex items-center justify-center gap-1.5 sm:gap-2">
            {[0, 1, 2, 3, 4].map((idx) =>
              visibleBoard[idx] !== undefined ? (
                <PlayingCard
                  key={idx}
                  card={visibleBoard[idx]}
                  size="board"
                  fourColor={fourColor}
                  noAnimate
                />
              ) : (
                <PlayingCard key={idx} emptySlot size="board" />
              ),
            )}
          </div>

          {hand.result && revealCount >= hand.board.length && (
            <div className="px-3.5 py-1.5 rounded-full bg-black/60 border border-emerald-400/45 text-xs font-bold text-emerald-200 text-center animate-pot-pop">
              {hand.result.summary}
            </div>
          )}
        </div>

        {/* Hero Seat (Bottom Center) */}
        <div className="flex flex-col items-center gap-1 z-10">
          <div
            className={`flex items-center gap-3 px-3.5 py-1.5 rounded-2xl border transition-all ${
              hero.folded
                ? 'bg-[#1c2029]/70 border-white/8 opacity-60'
                : isHeroTurn
                  ? 'bg-[#222836] border-[#f5c430] shadow-[0_0_18px_rgba(245,196,48,0.22)]'
                  : 'bg-[#1c2029]/95 border-white/12'
            }`}
          >
            <div className="flex gap-1.5">
              {hero.holeCards && (
                <>
                  <PlayingCard card={hero.holeCards[0]} size="hero" fourColor={fourColor} noAnimate />
                  <PlayingCard card={hero.holeCards[1]} size="hero" fourColor={fourColor} noAnimate />
                </>
              )}
            </div>
            <div className="leading-tight">
              <div className="flex items-center gap-1.5">
                <span className="text-xs sm:text-sm font-bold text-white">{hero.name}</span>
                <span className="px-1.5 py-0.5 rounded bg-[#f5c430] text-[#13161c] text-[10px] font-black">
                  {hero.position}
                </span>
              </div>
              <div className="text-sm sm:text-base font-black text-[#f5c430] tabular-nums mt-0.5">
                {formatAmount(hero.stack, bb, displayBB)}
              </div>
              {hero.streetBet > 0 && !hand.result && (
                <div className="text-[10px] text-amber-300 font-bold tabular-nums">
                  In {formatAmount(hero.streetBet, bb, displayBB)}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Action Controls */}
      <div className="shrink-0 pt-1.5 pb-1">
        {hand.result ? (
          <div className="max-w-xl mx-auto">
            <button
              type="button"
              onClick={handleNextHand}
              className="w-full py-2.5 sm:py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg cursor-pointer"
            >
              Deal Next 6-Max Hand <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="max-w-xl mx-auto flex flex-col gap-1.5">
            {isHeroTurn && (legal.canBet || legal.canRaise) && (
              <div className="bg-[#1c2029] border border-white/10 rounded-xl px-2.5 py-1.5 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  <div className="flex items-center gap-1 flex-wrap">
                    {presets.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => setBetTarget(p.amount)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                          Math.abs(betTarget - p.amount) < 0.05
                            ? 'bg-[#f5c430] text-[#13161c]'
                            : 'bg-white/8 text-slate-200 hover:bg-white/15'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <span className="text-xs font-black text-[#f5c430] tabular-nums">
                    {formatAmount(betTarget, bb, displayBB)}
                  </span>
                </div>
                {legal.maxRaiseTo > legal.minRaiseTo && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setBetTarget((v) => Math.max(legal.minRaiseTo, roundChips(v - bb)))
                      }
                      className="p-1 rounded-lg bg-white/8 text-slate-200 cursor-pointer"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="range"
                      className="bet-slider flex-1"
                      min={legal.minRaiseTo}
                      max={legal.maxRaiseTo}
                      step={bb / 2}
                      value={betTarget}
                      onChange={(e) => setBetTarget(roundChips(Number(e.target.value)))}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setBetTarget((v) => Math.min(legal.maxRaiseTo, roundChips(v + bb)))
                      }
                      className="p-1 rounded-lg bg-white/8 text-slate-200 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-1.5">
              {showRngPill && isHeroTurn && (
                <button
                  type="button"
                  onClick={() => setRngRoll(Math.floor(Math.random() * 100) + 1)}
                  className="px-2 py-2.5 rounded-xl bg-[#1c2029] border border-purple-400/35 text-purple-200 font-black text-xs flex items-center gap-1 tabular-nums cursor-pointer"
                >
                  <Dices className="w-3.5 h-3.5" />
                  {rngRoll}
                </button>
              )}
              <button
                type="button"
                disabled={!isHeroTurn || !legal.canFold}
                onClick={() => handleHeroAction({ type: 'fold' })}
                className="flex-1 py-2.5 sm:py-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-35 border border-rose-500/40 text-rose-300 font-bold text-xs sm:text-sm cursor-pointer disabled:cursor-not-allowed"
              >
                Fold
              </button>
              <button
                type="button"
                disabled={!isHeroTurn || (!legal.canCheck && !legal.canCall)}
                onClick={() => handleHeroAction({ type: legal.canCheck ? 'check' : 'call' })}
                className="flex-[1.2] py-2.5 sm:py-3 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-35 border border-emerald-400/45 text-emerald-200 font-bold text-xs sm:text-sm tabular-nums cursor-pointer disabled:cursor-not-allowed"
              >
                {legal.canCheck
                  ? 'Check'
                  : legal.canCall
                    ? `Call ${formatAmount(legal.callAmount, bb, displayBB)}`
                    : 'Check'}
              </button>
              <button
                type="button"
                disabled={!isHeroTurn || (!legal.canBet && !legal.canRaise)}
                onClick={() =>
                  handleHeroAction({
                    type:
                      betTarget >= legal.maxRaiseTo
                        ? 'all_in'
                        : legal.canBet
                          ? 'bet'
                          : 'raise',
                    amount: betTarget,
                  })
                }
                className="flex-[1.4] py-2.5 sm:py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] disabled:opacity-35 text-[#13161c] font-black text-xs sm:text-sm tabular-nums cursor-pointer disabled:cursor-not-allowed"
              >
                {betTarget >= legal.maxRaiseTo && (legal.canBet || legal.canRaise)
                  ? `All-In ${formatAmount(legal.maxRaiseTo, bb, displayBB)}`
                  : legal.canBet
                    ? `Bet ${formatAmount(betTarget, bb, displayBB)}`
                    : `Raise ${formatAmount(betTarget, bb, displayBB)}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
