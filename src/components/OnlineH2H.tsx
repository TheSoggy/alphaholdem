import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  LogOut,
  MessageSquare,
  Send,
  Share2,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { GameFormat, HandState, PlayerAction, SeatIndex } from '../engine/types';
import type { RoomSnapshot } from '../net/protocol';
import {
  generateRoomCode,
  HoldemRoomClient,
} from '../net/roomClient';
import type { ConnectionStatus } from '../net/roomClient';
import { PokerTable } from './PokerTable';

interface OnlineH2HProps {
  playerName: string;
  fourColor: boolean;
  displayBB: boolean;
  initialRoomCode?: string | null;
  onConnectionChange?: (connected: boolean) => void;
  onHandCompleted?: (hand: HandState, heroSeat: SeatIndex, opponentName: string) => void;
}

export const OnlineH2H: React.FC<OnlineH2HProps> = ({
  playerName,
  fourColor,
  displayBB,
  initialRoomCode,
  onConnectionChange,
  onHandCompleted,
}) => {
  const clientRef = useRef<HoldemRoomClient | null>(null);
  const [nameInput, setNameInput] = useState(playerName || 'Player');
  const [joinCode, setJoinCode] = useState(initialRoomCode?.toUpperCase() ?? '');
  const [format, setFormat] = useState<GameFormat>('cash');
  const [startingBB, setStartingBB] = useState<50 | 100 | 200>(100);

  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);

  const [copied, setCopied] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const lastRecordedHandRef = useRef<number>(0);

  useEffect(() => {
    const client = new HoldemRoomClient();
    clientRef.current = client;

    client.onStatus = (st, detail) => {
      setStatus(st);
      setStatusDetail(detail ?? '');
      onConnectionChange?.(st === 'connected');
    };
    client.onSnapshot = (snap) => {
      setSnapshot(snap);
      setErrorMsg(null);
    };
    client.onError = (msg) => {
      setErrorMsg(msg);
    };

    return () => {
      client.disconnect();
      onConnectionChange?.(false);
    };
  }, [onConnectionChange]);

  // Save completed online hands for Review if showdown revealed both hands
  useEffect(() => {
    if (!snapshot?.hand?.result || snapshot.yourSeat === null) return;
    if (snapshot.handNumber === lastRecordedHandRef.current) return;
    const h = snapshot.hand;
    if (h.players[0].holeCards && h.players[1].holeCards) {
      lastRecordedHandRef.current = snapshot.handNumber;
      const oppName = h.players[snapshot.yourSeat === 0 ? 1 : 0].name;
      onHandCompleted?.({ ...h, deck: [] }, snapshot.yourSeat, oppName);
    }
  }, [snapshot, onHandCompleted]);

  const connectToRoom = (code: string, isCreator: boolean) => {
    const clean = code.trim().toUpperCase();
    if (clean.length < 3) {
      setErrorMsg('Enter a valid room code (at least 3 characters).');
      return;
    }
    setActiveCode(clean);
    setErrorMsg(null);

    // Update URL query param cleanly so user can copy address bar too
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('room', clean);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore
    }

    clientRef.current?.connect({
      roomCode: clean,
      name: nameInput.trim() || 'Player',
      config: isCreator
        ? {
            format,
            smallBlind: 1,
            bigBlind: 2,
            startingStack: startingBB * 2,
            autoTopUp: format === 'cash',
          }
        : undefined,
    });
  };

  const handleCreate = () => {
    const code = generateRoomCode();
    setJoinCode(code);
    connectToRoom(code, true);
  };

  const handleLeave = () => {
    clientRef.current?.disconnect();
    setActiveCode(null);
    setSnapshot(null);
    setStatus('disconnected');
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore
    }
  };

  const inviteUrl = activeCode
    ? `${window.location.origin}${window.location.pathname}?room=${activeCode}`
    : '';

  const copyInvite = () => {
    if (!inviteUrl) return;
    navigator.clipboard?.writeText(inviteUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    clientRef.current?.sendChat(chatInput.trim());
    setChatInput('');
  };

  // LOBBY VIEW (not connected to a room yet)
  if (!activeCode) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-4">
        <div className="max-w-lg mx-auto space-y-4 pb-8">
          <div className="text-center space-y-1">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-xs font-bold text-emerald-300">
              <Users className="w-3.5 h-3.5" />
              Real-Time Heads-Up Rooms
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-white">Play a Friend Online</h1>
            <p className="text-xs sm:text-sm text-slate-400">
              Server-dealt deck with private hole cards, instant link sharing, works on phone & desktop.
            </p>
          </div>

          <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-4 space-y-4">
            {/* Nickname */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Your Name at Table
              </label>
              <input
                type="text"
                maxLength={18}
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Player"
                className="w-full px-3 py-2.5 rounded-xl bg-[#13161c] border border-white/12 text-sm font-semibold text-white focus:outline-none focus:border-[#f5c430]"
              />
            </div>

            {/* Join Existing Room */}
            <div className="space-y-2 pt-2 border-t border-white/8">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Join by Room Code
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={12}
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="e.g. K9Q4MX"
                  className="flex-1 px-3 py-2.5 rounded-xl bg-[#13161c] border border-white/12 text-sm font-black tracking-widest uppercase text-white focus:outline-none focus:border-[#f5c430]"
                />
                <button
                  type="button"
                  onClick={() => connectToRoom(joinCode, false)}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-[#13161c] font-black text-sm cursor-pointer"
                >
                  Join
                </button>
              </div>
            </div>

            {/* Create New Room */}
            <div className="space-y-3 pt-3 border-t border-white/8">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Or Create a Private Room
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="flex bg-[#13161c] p-1 rounded-xl border border-white/10">
                  {(['cash', 'sng'] as GameFormat[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setFormat(f)}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                        format === f ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
                      }`}
                    >
                      {f === 'cash' ? 'Cash' : 'SNG'}
                    </button>
                  ))}
                </div>
                <div className="flex bg-[#13161c] p-1 rounded-xl border border-white/10">
                  {([50, 100, 200] as const).map((bb) => (
                    <button
                      key={bb}
                      type="button"
                      onClick={() => setStartingBB(bb)}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                        startingBB === bb ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
                      }`}
                    >
                      {bb}bb
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={handleCreate}
                className="w-full py-3 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-2 shadow cursor-pointer"
              >
                <Share2 className="w-4 h-4" />
                Create H2H Room & Get Invite Link
              </button>
            </div>

            {errorMsg && (
              <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl p-2.5">
                {errorMsg}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // INSIDE ROOM VIEW
  const yourSeat: SeatIndex = snapshot?.yourSeat ?? 0;
  const bothSeated = Boolean(snapshot?.seats[0] && snapshot?.seats[1]);

  return (
    <div className="flex-1 min-h-0 flex flex-col relative">
      {/* Room Status Sub-bar */}
      <div className="shrink-0 bg-[#171b23] border-b border-white/8 px-2.5 sm:px-4 py-1.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {status === 'connected' ? (
              <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            )}
            <span className="text-xs font-black tracking-widest text-[#f5c430]">
              {activeCode}
            </span>
            <button
              type="button"
              onClick={copyInvite}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 text-[11px] font-semibold text-white cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" /> Copied Link
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" /> Invite
                </>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setChatOpen((o) => !o)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/15 text-[11px] font-semibold text-slate-200 cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Chat
              {(snapshot?.chat.length ?? 0) > 0 && (
                <span className="text-[10px] text-[#f5c430] font-bold">
                  {snapshot?.chat.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={handleLeave}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[11px] font-bold text-rose-300 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> Leave
            </button>
          </div>
        </div>
      </div>

      {/* Waiting State or Live Table */}
      {!snapshot || !bothSeated || !snapshot.hand ? (
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-3xl bg-[#1c2029] border border-white/12 p-5 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-[#f5c430]/15 border border-[#f5c430]/40 text-[#f5c430] flex items-center justify-center mx-auto">
              <Users className="w-6 h-6" />
            </div>

            <div>
              <h2 className="text-lg font-black text-white">
                {status === 'error'
                  ? 'Connection Failed'
                  : status === 'connecting'
                    ? 'Connecting to Room...'
                    : 'Waiting for Opponent'}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {status === 'error'
                  ? statusDetail
                  : 'Share the room code or invite link below. Cards deal automatically as soon as your friend joins.'}
              </p>
            </div>

            <div className="rounded-xl bg-[#13161c] border border-white/10 p-3 flex items-center justify-between gap-2">
              <span className="text-xs text-slate-300 truncate font-mono">{inviteUrl}</span>
              <button
                type="button"
                onClick={copyInvite}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-[#f5c430] text-[#13161c] text-xs font-black cursor-pointer"
              >
                {copied ? 'Copied!' : 'Copy Link'}
              </button>
            </div>

            {snapshot && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                {[0, 1].map((s) => {
                  const seat = snapshot.seats[s as SeatIndex];
                  return (
                    <div
                      key={s}
                      className="rounded-xl bg-[#13161c] border border-white/8 p-2.5"
                    >
                      <div className="text-[10px] uppercase text-slate-400 font-bold">
                        Seat {s + 1}
                      </div>
                      <div className="font-bold text-white mt-0.5">
                        {seat ? seat.name : 'Open Seat'}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {errorMsg && (
              <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl p-2">
                {errorMsg}
              </div>
            )}
          </div>
        </div>
      ) : (
        <PokerTable
          hand={{ ...snapshot.hand, deck: [] }}
          heroSeat={yourSeat}
          fourColor={fourColor}
          displayBB={displayBB}
          opponentSubtitle={
            snapshot.seats[yourSeat === 0 ? 1 : 0]?.connected ? 'Online' : 'Reconnecting'
          }
          showCoachButton={false}
          matchWinner={snapshot.matchWinner}
          onAction={(action: PlayerAction) => clientRef.current?.sendAction(action)}
          onNextHand={() => clientRef.current?.nextHand()}
          onRematch={() => clientRef.current?.resetMatch()}
        />
      )}

      {/* Collapsible Chat Drawer */}
      {chatOpen && (
        <div className="fixed inset-x-0 bottom-0 sm:inset-auto sm:right-4 sm:bottom-4 z-40 sm:w-80 h-80 bg-[#181c24] border border-white/15 rounded-t-2xl sm:rounded-2xl flex flex-col shadow-2xl animate-sheet-up">
          <div className="flex items-center justify-between px-3 py-2 border-b border-white/10">
            <span className="text-xs font-bold text-white">Room Chat ({activeCode})</span>
            <button
              type="button"
              onClick={() => setChatOpen(false)}
              className="p-1 rounded hover:bg-white/10 text-slate-300 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-1.5 text-xs">
            {(snapshot?.chat ?? []).map((m) => (
              <div key={m.id} className={m.system ? 'text-slate-400 italic' : 'text-slate-100'}>
                {!m.system && <span className="font-bold text-[#f5c430] mr-1">{m.sender}:</span>}
                {m.text}
              </div>
            ))}
          </div>
          <form onSubmit={handleSendChat} className="p-2 border-t border-white/10 flex gap-1.5">
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Say gg, nh..."
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#13161c] border border-white/12 text-xs text-white focus:outline-none focus:border-[#f5c430]"
            />
            <button
              type="submit"
              className="px-2.5 py-1.5 rounded-lg bg-[#f5c430] text-[#13161c] cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
