import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Eye,
  Loader2,
  LogOut,
  MessageSquare,
  Send,
  Share2,
  Sparkles,
  Trophy,
  Users,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import type { GameFormat, HandState, PlayerAction, SeatIndex } from '../engine/types';
import {
  fetchEloLeaderboard,
  joinQuickMatchQueue,
  leaveQuickMatchQueue,
  pollQuickMatchQueue,
  reportEloResult,
} from '../net/lobbyClient';
import type { EloEntry } from '../net/lobbyClient';
import type { RoomSnapshot } from '../net/protocol';
import { generateRoomCode, HoldemRoomClient } from '../net/roomClient';
import type { ConnectionStatus } from '../net/roomClient';
import { playSound } from '../utils/sound';
import { OnlineMultiTable } from './OnlineMultiTable';
import { PokerTable } from './PokerTable';

interface OnlineH2HProps {
  playerName: string;
  fourColor: boolean;
  displayBB: boolean;
  allInRunoutDrama: boolean;
  initialRoomCode?: string | null;
  initialMultiCode?: string | null;
  onConnectionChange?: (connected: boolean) => void;
  onHandCompleted?: (hand: HandState, heroSeat: SeatIndex, opponentName: string) => void;
}

export const OnlineH2H: React.FC<OnlineH2HProps> = ({
  playerName,
  fourColor,
  displayBB,
  allInRunoutDrama,
  initialRoomCode,
  initialMultiCode,
  onConnectionChange,
  onHandCompleted,
}) => {
  const [onlineTab, setOnlineTab] = useState<'h2h' | 'multi'>(
    initialMultiCode ? 'multi' : 'h2h',
  );
  const clientRef = useRef<HoldemRoomClient | null>(null);
  const [nameInput, setNameInput] = useState(playerName || 'Player');
  const [joinCode, setJoinCode] = useState(initialRoomCode?.toUpperCase() ?? '');
  const [format, setFormat] = useState<GameFormat>('cash');
  const [startingBB, setStartingBB] = useState<50 | 100 | 200>(100);
  const [shotClockSec, setShotClockSec] = useState<0 | 30 | 60>(30);
  const [rabbitHuntEnabled, setRabbitHuntEnabled] = useState(true);

  // Quick Match Queue & ELO Leaderboard state
  const queueIdRef = useRef<string>(`qm_${Math.random().toString(36).slice(2, 10)}`);
  const [queuing, setQueuing] = useState(false);
  const [queueStatus, setQueueStatus] = useState<string>('');
  const [leaderboard, setLeaderboard] = useState<EloEntry[]>([]);
  const [waitingInLobby, setWaitingInLobby] = useState(0);
  const reportedEloHandRef = useRef<number>(0);
  const titleFlashRef = useRef<number | null>(null);
  const origTitleRef = useRef<string>(typeof document !== 'undefined' ? document.title : 'AlphaHoldem');

  const notifyQuickMatchFound = (opponentName?: string) => {
    playSound('match', true);
    if (typeof document !== 'undefined' && document.hidden) {
      if (titleFlashRef.current) window.clearInterval(titleFlashRef.current);
      const baseTitle = origTitleRef.current || 'AlphaHoldem';
      let toggle = true;
      document.title = '⚡ Match Found! — AlphaHoldem';
      titleFlashRef.current = window.setInterval(() => {
        toggle = !toggle;
        document.title = toggle ? '⚡ Match Found! — AlphaHoldem' : baseTitle;
      }, 900);
      const onFocus = () => {
        if (titleFlashRef.current) {
          window.clearInterval(titleFlashRef.current);
          titleFlashRef.current = null;
        }
        document.title = baseTitle;
        window.removeEventListener('focus', onFocus);
      };
      window.addEventListener('focus', onFocus);

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification('⚡ AlphaHoldem Match Found!', {
            body: `Seated vs ${opponentName ?? 'Opponent'} (${startingBB}bb HU). Jump back to the table!`,
            tag: 'alphaholdem-quickmatch',
          });
        } catch {
          // ignore mobile browser Notification constructor restrictions
        }
      }
    }
  };

  useEffect(() => {
    return () => {
      if (titleFlashRef.current) {
        window.clearInterval(titleFlashRef.current);
        titleFlashRef.current = null;
        if (typeof document !== 'undefined') document.title = origTitleRef.current;
      }
    };
  }, []);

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

  // Client-side nudge if shot clock passes deadline (backs up DO alarm / local dev server)
  useEffect(() => {
    if (!snapshot?.turnDeadlineMs || snapshot.hand?.result) return;
    const ms = Math.max(200, snapshot.turnDeadlineMs - Date.now() + 250);
    const t = window.setTimeout(() => {
      clientRef.current?.checkTimeout();
    }, ms);
    return () => clearTimeout(t);
  }, [snapshot?.turnDeadlineMs, snapshot?.hand?.result]);

  useEffect(() => {
    if (!snapshot?.hand?.result || snapshot.yourSeat === null) return;
    if (snapshot.handNumber === lastRecordedHandRef.current) return;
    const h = snapshot.hand;
    if (h.players[0].holeCards && h.players[1].holeCards) {
      lastRecordedHandRef.current = snapshot.handNumber;
      const oppName = h.players[snapshot.yourSeat === 0 ? 1 : 0].name;
      onHandCompleted?.({ ...h, deck: [] }, snapshot.yourSeat, oppName);
    }
    // Report ELO when a decisive match/big pot concludes (only winner's client reports once)
    if (
      snapshot.matchWinner !== null &&
      snapshot.matchWinner === snapshot.yourSeat &&
      reportedEloHandRef.current !== snapshot.handNumber
    ) {
      reportedEloHandRef.current = snapshot.handNumber;
      const loserSeat = snapshot.yourSeat === 0 ? 1 : 0;
      const winnerName = h.players[snapshot.yourSeat].name;
      const loserName = h.players[loserSeat].name;
      void reportEloResult(winnerName, loserName);
    }
  }, [snapshot, onHandCompleted]);

  // Fetch ELO Leaderboard when sitting in lobby
  useEffect(() => {
    if (activeCode || onlineTab !== 'h2h') return;
    fetchEloLeaderboard()
      .then((d) => {
        setLeaderboard(d.leaderboard);
        setWaitingInLobby(d.waitingCount);
      })
      .catch(() => {});
  }, [activeCode, onlineTab]);

  // Quick Match polling
  useEffect(() => {
    if (!queuing) return;
    const iv = window.setInterval(async () => {
      try {
        const res = await pollQuickMatchQueue(queueIdRef.current);
        if (res.matched && res.roomCode) {
          setQueuing(false);
          setQueueStatus(`Matched vs ${res.opponentName ?? 'Opponent'}!`);
          notifyQuickMatchFound(res.opponentName);
          connectToRoom(res.roomCode, false);
        } else if (res.waitingCount !== undefined) {
          setWaitingInLobby(res.waitingCount);
        }
      } catch {
        // retry next tick
      }
    }, 2000);
    return () => window.clearInterval(iv);
  }, [queuing]);

  const handleToggleQuickMatch = async () => {
    if (queuing) {
      setQueuing(false);
      setQueueStatus('');
      await leaveQuickMatchQueue(queueIdRef.current);
      return;
    }
    setQueuing(true);
    setQueueStatus('Searching for an opponent...');
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
    try {
      const res = await joinQuickMatchQueue(
        queueIdRef.current,
        nameInput.trim() || 'Player',
        startingBB,
      );
      if (res.matched && res.roomCode) {
        setQueuing(false);
        setQueueStatus(`Matched vs ${res.opponentName ?? 'Opponent'}!`);
        notifyQuickMatchFound(res.opponentName);
        connectToRoom(res.roomCode, true);
      } else {
        setWaitingInLobby(res.waitingCount ?? 1);
      }
    } catch {
      setQueuing(false);
      setQueueStatus('Matchmaking unavailable right now.');
    }
  };

  const connectToRoom = (code: string, isCreator: boolean) => {
    const clean = code.trim().toUpperCase();
    if (clean.length < 3) {
      setErrorMsg('Enter a valid room code (at least 3 characters).');
      return;
    }
    setActiveCode(clean);
    setErrorMsg(null);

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
      roomOptions: isCreator
        ? { shotClockSec, rabbitHuntEnabled }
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

  if (!activeCode) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-4">
        <div className="max-w-lg mx-auto space-y-4 pb-20 sm:pb-8">
          {/* Sub-mode switcher: H2H + Quick Match vs 6-Max Home Game */}
          <div className="flex items-center justify-center">
            <div className="flex items-center gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10">
              <button
                type="button"
                onClick={() => setOnlineTab('h2h')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  onlineTab === 'h2h'
                    ? 'bg-[#f5c430] text-[#13161c]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Heads-Up & Quick Match
              </button>
              <button
                type="button"
                onClick={() => setOnlineTab('multi')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  onlineTab === 'multi'
                    ? 'bg-[#f5c430] text-[#13161c]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                6-Max Home Game
              </button>
            </div>
          </div>

          {onlineTab === 'multi' ? (
            <OnlineMultiTable
              playerName={playerName}
              fourColor={fourColor}
              displayBB={displayBB}
              initialMultiCode={initialMultiCode}
              onConnectionChange={onConnectionChange}
            />
          ) : (
            <>
              <div className="text-center space-y-1">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-xs font-bold text-emerald-300">
                  <Users className="w-3.5 h-3.5" />
                  Real-Time Heads-Up & ELO Matchmaking
                </div>
                <h1 className="text-xl sm:text-2xl font-black text-white">Play Online</h1>
                <p className="text-xs sm:text-sm text-slate-400">
                  Quick Match queue with persistent ELO ratings, or private rooms with shot clock & Rabbit Hunt.
                </p>
              </div>

              {/* Quick Match Queue Card */}
              <div className="rounded-2xl bg-gradient-to-br from-sky-500/15 to-emerald-500/10 border border-sky-400/35 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Zap className="w-4 h-4 text-[#f5c430]" />
                    <span className="text-sm font-black text-white">Quick Match Lobby</span>
                  </div>
                  <span className="text-[11px] font-bold text-emerald-300 tabular-nums">
                    {waitingInLobby} in queue
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleToggleQuickMatch}
                  className={`w-full py-2.5 rounded-xl font-black text-sm flex items-center justify-center gap-2 cursor-pointer ${
                    queuing
                      ? 'bg-rose-500/25 border border-rose-400/50 text-rose-200'
                      : 'bg-sky-500 hover:bg-sky-400 text-[#13161c]'
                  }`}
                >
                  {queuing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Cancel Search ({startingBB}bb)
                    </>
                  ) : (
                    <>
                      <Zap className="w-4 h-4" /> Find Ranked Match ({startingBB}bb)
                    </>
                  )}
                </button>
                {queueStatus && (
                  <div className="text-[11px] text-center text-sky-200 font-semibold">
                    {queueStatus}
                  </div>
                )}
              </div>

          <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-4 space-y-4">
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

              {/* Shot Clock & Rabbit Hunt */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="text-[10px] font-bold uppercase text-slate-400 mb-1 flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Shot Clock
                  </div>
                  <div className="grid grid-cols-3 gap-1 bg-[#13161c] p-1 rounded-xl border border-white/10">
                    {([0, 30, 60] as const).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setShotClockSec(sec)}
                        className={`py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                          shotClockSec === sec
                            ? 'bg-sky-400 text-[#13161c]'
                            : 'text-slate-300'
                        }`}
                      >
                        {sec === 0 ? 'Off' : `${sec}s`}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase text-slate-400 mb-1 flex items-center gap-1">
                    <Sparkles className="w-3 h-3" /> Rabbit Hunt
                  </div>
                  <button
                    type="button"
                    onClick={() => setRabbitHuntEnabled((v) => !v)}
                    className={`w-full py-1.5 rounded-xl border text-xs font-bold cursor-pointer ${
                      rabbitHuntEnabled
                        ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                        : 'bg-[#13161c] border-white/10 text-slate-400'
                    }`}
                  >
                    {rabbitHuntEnabled ? 'Enabled' : 'Disabled'}
                  </button>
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

          {/* Persistent ELO Leaderboard */}
          {leaderboard.length > 0 && (
            <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-4 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-[#f5c430]">
                <Trophy className="w-3.5 h-3.5" /> Global H2H ELO Leaderboard
              </div>
              <div className="divide-y divide-white/6">
                {leaderboard.slice(0, 8).map((row, idx) => (
                  <div
                    key={row.name}
                    className="py-1.5 flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="w-5 text-slate-400 font-bold tabular-nums">#{idx + 1}</span>
                      <span className="font-bold text-white">{row.name}</span>
                    </div>
                    <div className="flex items-center gap-3 tabular-nums">
                      <span className="text-slate-400 text-[11px]">
                        {row.wins}W–{row.losses}L
                      </span>
                      <span className="font-black text-emerald-400">{row.elo}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
            </>
          )}
        </div>
      </div>
    );
  }

  const yourSeat: SeatIndex = snapshot?.yourSeat ?? 0;
  const bothSeated = Boolean(snapshot?.seats[0] && snapshot?.seats[1]);
  const hand = snapshot?.hand ?? null;
  const canShowHand = Boolean(
    hand?.result?.reason === 'fold' &&
      snapshot?.yourSeat !== null &&
      !snapshot?.shownSeats.includes(yourSeat),
  );
  const canRabbitHunt = Boolean(
    snapshot?.options.rabbitHuntEnabled &&
      hand?.result?.reason === 'fold' &&
      hand.board.length < 5 &&
      !snapshot.rabbitCards,
  );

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
            {snapshot && (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                  snapshot.yourSeat !== null
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/30'
                    : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
                }`}
              >
                {snapshot.yourSeat !== null ? `Seat ${snapshot.yourSeat + 1}` : 'Spectator'}
              </span>
            )}
            <button
              type="button"
              onClick={copyInvite}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 text-[11px] font-semibold text-white cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" /> Copied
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

      {!snapshot || !bothSeated || !hand ? (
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
          hand={{ ...hand, deck: [] }}
          heroSeat={yourSeat}
          isSpectator={snapshot.yourSeat === null}
          fourColor={fourColor}
          displayBB={displayBB}
          allInRunoutDrama={allInRunoutDrama}
          opponentSubtitle={
            snapshot.seats[yourSeat === 0 ? 1 : 0]?.connected ? 'Online' : 'Reconnecting'
          }
          showCoachButton={false}
          matchWinner={snapshot.matchWinner}
          turnDeadlineMs={snapshot.turnDeadlineMs}
          rabbitCards={snapshot.rabbitCards}
          extraPostHandActions={
            <>
              {canShowHand && (
                <button
                  type="button"
                  onClick={() => clientRef.current?.showHand()}
                  className="px-3 py-2.5 sm:py-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Eye className="w-3.5 h-3.5 text-[#f5c430]" /> Show
                </button>
              )}
              {canRabbitHunt && (
                <button
                  type="button"
                  onClick={() => clientRef.current?.rabbitHunt()}
                  className="px-3 py-2.5 sm:py-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-xs font-bold text-emerald-200 flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Rabbit
                </button>
              )}
            </>
          }
          onAction={(action: PlayerAction) => clientRef.current?.sendAction(action)}
          onNextHand={() => clientRef.current?.nextHand()}
          onRematch={() => clientRef.current?.resetMatch()}
        />
      )}

      {chatOpen && (
        <div className="fixed inset-x-0 bottom-14 sm:bottom-4 sm:inset-x-auto sm:right-4 z-40 sm:w-80 h-80 bg-[#181c24] border border-white/15 rounded-t-2xl sm:rounded-2xl flex flex-col shadow-2xl animate-sheet-up">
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
