import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Clock,
  Coffee,
  Copy,
  Eye,
  LogOut,
  MessageSquare,
  PlusCircle,
  Send,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { getMultiwayLegalActions } from '../engine/multiway';
import { roundChips } from '../engine/game';
import { generateRoomCode } from '../net/roomClient';
import { MultiRoomClient } from '../net/lobbyClient';
import type { MultiRoomSnapshot } from '../net/lobbyClient';
import { PlayingCard } from './PlayingCard';
import { formatAmount } from './PokerTable';

interface OnlineMultiTableProps {
  playerName: string;
  fourColor: boolean;
  displayBB: boolean;
  initialMultiCode?: string | null;
  onConnectionChange?: (connected: boolean) => void;
}

export const OnlineMultiTable: React.FC<OnlineMultiTableProps> = ({
  playerName,
  fourColor,
  displayBB,
  initialMultiCode,
  onConnectionChange,
}) => {
  const clientRef = useRef<MultiRoomClient | null>(null);
  const [nameInput, setNameInput] = useState(playerName || 'Player');
  const [joinCode, setJoinCode] = useState(initialMultiCode?.toUpperCase() ?? '');
  const [startingBB, setStartingBB] = useState<50 | 100 | 200>(100);
  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [snap, setSnap] = useState<MultiRoomSnapshot | null>(null);
  const [copied, setCopied] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [clockSec, setClockSec] = useState<number | null>(null);

  // Live 30s Shot Clock countdown + timeout trigger
  useEffect(() => {
    if (!snap?.turnDeadlineMs || snap.hand?.result) {
      setClockSec(null);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((snap.turnDeadlineMs! - Date.now()) / 1000));
      setClockSec(rem);
      if (rem <= 0) clientRef.current?.checkTimeout();
    };
    tick();
    const iv = window.setInterval(tick, 500);
    return () => window.clearInterval(iv);
  }, [snap?.turnDeadlineMs, snap?.hand?.result]);

  useEffect(() => {
    const client = new MultiRoomClient();
    clientRef.current = client;
    client.onStatus = (ok) => {
      setConnected(ok);
      onConnectionChange?.(ok);
    };
    client.onSnapshot = (s) => setSnap(s);
    return () => {
      client.disconnect();
      onConnectionChange?.(false);
    };
  }, [onConnectionChange]);

  useEffect(() => {
    if (initialMultiCode && !activeCode) {
      connect(initialMultiCode);
    }
  }, [initialMultiCode]);

  const connect = (code: string) => {
    const clean = code.trim().toUpperCase();
    if (clean.length < 3) return;
    setActiveCode(clean);
    clientRef.current?.connect(clean, nameInput.trim() || 'Player', startingBB);
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('multi', clean);
      window.history.replaceState({}, '', u.toString());
    } catch {
      // ignore
    }
  };

  const leave = () => {
    clientRef.current?.disconnect();
    setActiveCode(null);
    setSnap(null);
    setConnected(false);
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('multi');
      window.history.replaceState({}, '', u.toString());
    } catch {
      // ignore
    }
  };

  const copyInvite = () => {
    if (!activeCode) return;
    const u = `${window.location.origin}${window.location.pathname}?multi=${activeCode}`;
    navigator.clipboard?.writeText(u).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const hand = snap?.hand ?? null;
  const yourIdx = snap?.yourSeat ?? null;
  const isYourTurn = Boolean(hand && !hand.result && yourIdx !== null && hand.toAct === yourIdx);
  const legal = useMemo(
    () => (hand && yourIdx !== null ? getMultiwayLegalActions({ ...hand, deck: [] }, yourIdx) : null),
    [hand, yourIdx],
  );
  const [betTarget, setBetTarget] = useState<number>(4);

  useEffect(() => {
    if (legal && isYourTurn) setBetTarget(legal.minRaiseTo || 4);
  }, [legal?.minRaiseTo, isYourTurn]);

  if (!activeCode) {
    return (
      <div className="max-w-lg mx-auto w-full rounded-3xl bg-[#1c2029] border border-white/10 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Users className="w-5 h-5 text-[#f5c430]" />
          <div>
            <h2 className="text-base font-black text-white">2–6 Player Private Home Game</h2>
            <p className="text-xs text-slate-400">
              PokerNow-style live multiway room backed by Cloudflare Durable Objects
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
              Display Name
            </label>
            <input
              type="text"
              maxLength={18}
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#13161c] border border-white/12 text-sm text-white focus:outline-none focus:border-[#f5c430]"
            />
          </div>

          <div>
            <div className="text-[11px] font-bold uppercase text-slate-400 mb-1">
              Starting Stack
            </div>
            <div className="grid grid-cols-3 gap-1.5 bg-[#13161c] p-1 rounded-xl border border-white/10">
              {([50, 100, 200] as const).map((bb) => (
                <button
                  key={bb}
                  type="button"
                  onClick={() => setStartingBB(bb)}
                  className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    startingBB === bb ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
                  }`}
                >
                  {bb} bb
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => connect(`HM${generateRoomCode().slice(0, 4)}`)}
            className="w-full py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm cursor-pointer"
          >
            Create 6-Max Home Game
          </button>

          <div className="flex gap-2 pt-1">
            <input
              type="text"
              maxLength={12}
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="Enter Home Game code..."
              className="flex-1 px-3 py-2 rounded-xl bg-[#13161c] border border-white/12 text-sm font-mono uppercase text-white focus:outline-none focus:border-sky-400"
            />
            <button
              type="button"
              onClick={() => connect(joinCode)}
              className="px-4 py-2 rounded-xl bg-sky-500/25 hover:bg-sky-500/35 border border-sky-400/40 text-sky-200 font-bold text-sm cursor-pointer"
            >
              Join
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col max-w-5xl w-full mx-auto px-2 sm:px-4 py-2 gap-2">
      {/* Room Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#1c2029] border border-white/10 rounded-xl px-3 py-2">
        <div className="flex items-center gap-2">
          {connected ? (
            <Wifi className="w-4 h-4 text-emerald-400" />
          ) : (
            <WifiOff className="w-4 h-4 text-amber-400" />
          )}
          <span className="text-xs font-black text-white">
            6-Max Room <span className="text-[#f5c430] font-mono">{activeCode}</span>
          </span>
          <span className="text-[11px] text-slate-400">
            ({snap?.seats.length ?? 1}/6 seated)
          </span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {clockSec !== null && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-black tabular-nums ${
                clockSec <= 7
                  ? 'bg-rose-500/25 text-rose-200 border border-rose-400/40'
                  : 'bg-white/8 text-amber-300'
              }`}
            >
              <Clock className="w-3 h-3" /> {clockSec}s
            </span>
          )}
          <button
            type="button"
            onClick={() => clientRef.current?.rebuy()}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-xs font-bold text-emerald-200 cursor-pointer"
            title="Top up stack to starting BB between hands"
          >
            <PlusCircle className="w-3.5 h-3.5" /> Rebuy
          </button>
          <button
            type="button"
            onClick={() => clientRef.current?.toggleSitOut()}
            className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold cursor-pointer ${
              snap?.yourSittingOut
                ? 'bg-amber-500/25 border border-amber-400/45 text-amber-200'
                : 'bg-white/8 hover:bg-white/15 text-slate-200'
            }`}
          >
            <Coffee className="w-3.5 h-3.5" /> {snap?.yourSittingOut ? 'Sit Back In' : 'Sit Out'}
          </button>
          <button
            type="button"
            onClick={() => setChatOpen((v) => !v)}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-bold text-slate-200 cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" /> Chat
            {(snap?.chat.length ?? 0) > 0 && (
              <span className="text-[10px] px-1 rounded bg-sky-500/30 text-sky-200">
                {snap!.chat.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={copyInvite}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-bold text-slate-200 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Invite'}
          </button>
          <button
            type="button"
            onClick={leave}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-xs font-bold text-rose-200 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" /> Leave
          </button>
        </div>
      </div>

      {/* Inline Table Chat Drawer */}
      {chatOpen && (
        <div className="rounded-xl bg-[#1c2029] border border-white/12 p-2.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-300">
            <span>Table Chat</span>
            <button type="button" onClick={() => setChatOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="max-h-28 overflow-y-auto space-y-1 text-xs">
            {(snap?.chat ?? []).length === 0 ? (
              <div className="text-slate-500 italic">No messages yet.</div>
            ) : (
              snap!.chat.map((m) => (
                <div key={m.id}>
                  <strong className="text-[#f5c430]">{m.sender}:</strong>{' '}
                  <span className="text-slate-200">{m.text}</span>
                </div>
              ))
            )}
          </div>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!chatInput.trim()) return;
              clientRef.current?.sendChat(chatInput.trim());
              setChatInput('');
            }}
          >
            <input
              type="text"
              maxLength={140}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Say something..."
              className="flex-1 px-2.5 py-1 rounded-lg bg-[#13161c] border border-white/10 text-xs text-white focus:outline-none focus:border-[#f5c430]"
            />
            <button
              type="submit"
              className="px-2.5 py-1 rounded-lg bg-[#f5c430] text-[#13161c] font-bold text-xs cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      )}

      {!hand ? (
        <div className="flex-1 rounded-3xl bg-[#1c2029] border border-white/10 flex flex-col items-center justify-center p-8 text-center gap-3">
          <Users className="w-8 h-8 text-[#f5c430]" />
          <div className="text-base font-bold text-white">
            Waiting for at least 2 players to join ({snap?.seats.length ?? 1}/6)
          </div>
          <p className="text-xs text-slate-400 max-w-sm">
            Share the invite link or room code <strong className="text-[#f5c430]">{activeCode}</strong> with up to 5 friends. Dealing starts automatically when the 2nd player joins.
          </p>
        </div>
      ) : (
        <>
          {/* Felt */}
          <div className="flex-1 min-h-0 felt-oval rounded-[32px] border border-white/12 p-3 sm:p-4 flex flex-col justify-between">
            {/* Opponents */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
              {hand.players.map((p, idx) => {
                if (idx === yourIdx) return null;
                const isTurn = !hand.result && hand.toAct === idx;
                return (
                  <div
                    key={idx}
                    className={`rounded-xl px-2.5 py-1.5 border ${
                      p.folded
                        ? 'bg-[#13161c]/55 border-white/6 opacity-50'
                        : isTurn
                          ? 'bg-[#222836] border-[#f5c430]'
                          : 'bg-[#1c2029]/90 border-white/10'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-bold">
                      <span className="text-white truncate">{p.name}</span>
                      <span className="px-1 rounded bg-white/10 text-[9px] text-amber-300">
                        {p.position}
                      </span>
                    </div>
                    <div className="flex items-center justify-between mt-1">
                      <span className="text-xs font-black text-[#f5c430] tabular-nums">
                        {formatAmount(p.stack, hand.bigBlind, displayBB)}
                      </span>
                      <div className="flex gap-0.5">
                        {p.holeCards ? (
                          <>
                            <PlayingCard card={p.holeCards[0]} size="sm" fourColor={fourColor} noAnimate />
                            <PlayingCard card={p.holeCards[1]} size="sm" fourColor={fourColor} noAnimate />
                          </>
                        ) : !p.folded ? (
                          <>
                            <div className="w-4 h-5 rounded-[3px] bg-sky-900 border border-sky-400/40" />
                            <div className="w-4 h-5 rounded-[3px] bg-sky-900 border border-sky-400/40" />
                          </>
                        ) : null}
                      </div>
                    </div>
                    <div className="text-[9px] text-slate-300 mt-0.5 truncate">
                      {p.lastActionLabel ?? (p.folded ? 'Folded' : 'Ready')}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Center Pot + Board */}
            <div className="flex flex-col items-center gap-2 my-2">
              <span className="px-3 py-1 rounded-full bg-black/45 border border-[#f5c430]/40 text-xs sm:text-sm font-black text-[#f5c430] tabular-nums">
                Pot {formatAmount(hand.pot, hand.bigBlind, displayBB)} · {hand.street.toUpperCase()}
              </span>
              <div className="flex items-center justify-center gap-1.5">
                {[0, 1, 2, 3, 4].map((idx) =>
                  hand.board[idx] !== undefined ? (
                    <PlayingCard key={idx} card={hand.board[idx]} size="board" fourColor={fourColor} noAnimate />
                  ) : (
                    <PlayingCard key={idx} emptySlot size="board" />
                  ),
                )}
              </div>
              {hand.result && (
                <div className="px-3.5 py-1.5 rounded-full bg-black/60 border border-emerald-400/45 text-xs font-bold text-emerald-200">
                  {hand.result.summary}
                </div>
              )}
            </div>

            {/* Your Seat */}
            {yourIdx !== null && hand.players[yourIdx] && (
              <div className="flex justify-center">
                <div
                  className={`flex items-center gap-3 px-3.5 py-1.5 rounded-2xl border ${
                    isYourTurn
                      ? 'bg-[#222836] border-[#f5c430] shadow-[0_0_16px_rgba(245,196,48,0.25)]'
                      : 'bg-[#1c2029]/95 border-white/12'
                  }`}
                >
                  <div className="flex gap-1.5">
                    {hand.players[yourIdx].holeCards && (
                      <>
                        <PlayingCard
                          card={hand.players[yourIdx].holeCards![0]}
                          size="hero"
                          fourColor={fourColor}
                          noAnimate
                        />
                        <PlayingCard
                          card={hand.players[yourIdx].holeCards![1]}
                          size="hero"
                          fourColor={fourColor}
                          noAnimate
                        />
                      </>
                    )}
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                      <span>{hand.players[yourIdx].name}</span>
                      <span className="px-1.5 py-0.2 rounded bg-[#f5c430] text-[#13161c] text-[10px] font-black">
                        {hand.players[yourIdx].position}
                      </span>
                    </div>
                    <div className="text-sm font-black text-[#f5c430] tabular-nums">
                      {formatAmount(hand.players[yourIdx].stack, hand.bigBlind, displayBB)}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Controls */}
          <div className="max-w-xl mx-auto w-full">
            {hand.result ? (
              <div className="flex gap-2">
                {hand.result.reason === 'fold' &&
                  yourIdx !== null &&
                  !snap?.shownSeats.includes(yourIdx) && (
                    <button
                      type="button"
                      onClick={() => clientRef.current?.showHand()}
                      className="px-3 py-2.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 font-bold text-xs flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Eye className="w-3.5 h-3.5" /> Show Hand
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => clientRef.current?.nextHand()}
                  className="flex-1 py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-1 cursor-pointer"
                >
                  Deal Next Hand <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            ) : legal && isYourTurn ? (
              <div className="space-y-1.5">
                {(legal.canBet || legal.canRaise) && (
                  <div className="flex items-center gap-2 bg-[#1c2029] border border-white/10 rounded-xl px-3 py-1.5">
                    <input
                      type="range"
                      className="bet-slider flex-1"
                      min={legal.minRaiseTo}
                      max={legal.maxRaiseTo}
                      step={hand.bigBlind / 2}
                      value={betTarget}
                      onChange={(e) => setBetTarget(roundChips(Number(e.target.value)))}
                    />
                    <span className="text-xs font-black text-[#f5c430] tabular-nums">
                      {formatAmount(betTarget, hand.bigBlind, displayBB)}
                    </span>
                  </div>
                )}
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={!legal.canFold}
                    onClick={() => clientRef.current?.sendAction({ type: 'fold' })}
                    className="flex-1 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 font-bold text-xs cursor-pointer disabled:opacity-35"
                  >
                    Fold
                  </button>
                  <button
                    type="button"
                    disabled={!legal.canCheck && !legal.canCall}
                    onClick={() =>
                      clientRef.current?.sendAction({ type: legal.canCheck ? 'check' : 'call' })
                    }
                    className="flex-1 py-2.5 rounded-xl bg-emerald-500/20 border border-emerald-400/45 text-emerald-200 font-bold text-xs cursor-pointer disabled:opacity-35"
                  >
                    {legal.canCheck
                      ? 'Check'
                      : `Call ${formatAmount(legal.callAmount, hand.bigBlind, displayBB)}`}
                  </button>
                  <button
                    type="button"
                    disabled={!legal.canBet && !legal.canRaise}
                    onClick={() =>
                      clientRef.current?.sendAction({
                        type:
                          betTarget >= legal.maxRaiseTo
                            ? 'all_in'
                            : legal.canBet
                              ? 'bet'
                              : 'raise',
                        amount: betTarget,
                      })
                    }
                    className="flex-1 py-2.5 rounded-xl bg-[#f5c430] text-[#13161c] font-black text-xs cursor-pointer disabled:opacity-35"
                  >
                    {legal.canBet ? 'Bet' : 'Raise'}{' '}
                    {formatAmount(betTarget, hand.bigBlind, displayBB)}
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-center text-xs text-slate-400 py-2">
                Waiting for {hand.toAct !== null ? hand.players[hand.toAct]?.name : 'next hand'}...
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
