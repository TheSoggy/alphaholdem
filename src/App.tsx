import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CoachAnalysis } from './engine/coach';
import { applyAction, createHand, otherSeat } from './engine/game';
import type {
  BotDifficulty,
  HandState,
  PlayerAction,
  SavedHand,
  SeatIndex,
  SessionStats,
  TableConfig,
} from './engine/types';
import { EMPTY_STATS } from './engine/types';
import { CoachDrawer } from './components/CoachDrawer';
import { HandReviewModal } from './components/HandReviewModal';
import { OnlineH2H } from './components/OnlineH2H';
import { PokerTable } from './components/PokerTable';
import { PreflopCharts } from './components/PreflopCharts';
import { SettingsModal } from './components/SettingsModal';
import { SpotTrainer } from './components/SpotTrainer';
import { StatsModal } from './components/StatsModal';
import { TopBar } from './components/TopBar';
import type { AppMode } from './components/TopBar';
import { playSound } from './utils/sound';
import {
  loadSavedHands,
  loadSettings,
  loadStats,
  persistSavedHands,
  saveSettings,
  saveStats,
  updateStatsWithHand,
} from './utils/storage';
import type { AppSettings } from './utils/storage';
import { engineClient } from './worker/engineClient';

const BOT_NAMES: Record<BotDifficulty, { name: string; tag: string }> = {
  reg: { name: 'Club Reg', tag: 'TAG AI' },
  shark: { name: 'AlphaShark', tag: 'GTO AI' },
  lag: { name: 'HyperLAG', tag: 'LAG AI' },
};

function configFromSettings(s: AppSettings): TableConfig {
  return {
    format: s.format,
    smallBlind: 1,
    bigBlind: 2,
    startingStack: s.startingBB * 2,
    autoTopUp: s.format === 'cash' ? s.autoTopUp : false,
    sngHandsPerLevel: 8,
  };
}

function getInitialRoomParam(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('room');
    return code && code.trim().length >= 3 ? code.trim().toUpperCase() : null;
  } catch {
    return null;
  }
}

function makeFreshAiHand(
  settings: AppSettings,
  handNumber: number,
  buttonSeat: SeatIndex,
  stacks: [number, number],
): HandState {
  const bot = BOT_NAMES[settings.difficulty];
  return createHand({
    handNumber,
    config: configFromSettings(settings),
    buttonSeat,
    stacks,
    names: [settings.playerName.trim() || 'Hero', bot.name],
  });
}

export function App() {
  const initialRoom = getInitialRoomParam();
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [mode, setMode] = useState<AppMode>(initialRoom ? 'online' : 'play');

  const [hand, setHand] = useState<HandState>(() => {
    const init = loadSettings();
    const stack = init.startingBB * 2;
    return makeFreshAiHand(init, 1, 0, [stack, stack]);
  });
  const [matchWinner, setMatchWinner] = useState<SeatIndex | null>(null);
  const [botThinking, setBotThinking] = useState(false);

  const [savedHands, setSavedHands] = useState<SavedHand[]>(() => loadSavedHands());
  const [stats, setStats] = useState<SessionStats>(() => loadStats());

  const [coachOpen, setCoachOpen] = useState(false);
  const [coachLoading, setCoachLoading] = useState(false);
  const [coachAnalysis, setCoachAnalysis] = useState<CoachAnalysis | null>(null);

  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewHandId, setReviewHandId] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [onlineConnected, setOnlineConnected] = useState(false);

  const recordedHandKeyRef = useRef<string>('');
  const latestSavedIdRef = useRef<string | null>(null);

  const recordCompletedHand = useCallback(
    (completed: HandState, heroSeat: SeatIndex, oppName: string, handMode: 'ai' | 'online') => {
      if (!completed.result) return;
      const h0 = completed.players[0].holeCards;
      const h1 = completed.players[1].holeCards;
      if (!h0 || !h1) return;

      const id = `${handMode}_${Date.now()}_${completed.handNumber}`;
      latestSavedIdRef.current = id;
      const entry: SavedHand = {
        id,
        handNumber: completed.handNumber,
        timestamp: Date.now(),
        mode: handMode,
        opponentName: oppName,
        smallBlind: completed.smallBlind,
        bigBlind: completed.bigBlind,
        buttonSeat: completed.buttonSeat,
        heroSeat,
        startingStacks: completed.startingStacks,
        holeCards: [h0, h1],
        board: completed.board,
        actions: completed.actions,
        result: completed.result,
      };

      setSavedHands((prev) => {
        const next = [entry, ...prev].slice(0, 80);
        persistSavedHands(next);
        return next;
      });

      setStats((prev) => {
        const next = updateStatsWithHand(prev, completed, heroSeat);
        saveStats(next);
        return next;
      });
    },
    [],
  );

  // Record finished AI hand once + detect SNG match winner + sound feedback
  useEffect(() => {
    if (!hand.result) return;
    const key = `${hand.handNumber}_${hand.actions.length}`;
    if (recordedHandKeyRef.current === key) return;
    recordedHandKeyRef.current = key;

    const heroWon = hand.result.winners.includes(0);
    playSound(heroWon ? 'win' : 'lose', settings.soundEnabled);

    recordCompletedHand(hand, 0, BOT_NAMES[settings.difficulty].name, 'ai');

    if (hand.config.format === 'sng') {
      if (hand.players[0].stack <= 0) setMatchWinner(1);
      else if (hand.players[1].stack <= 0) setMatchWinner(0);
    }
  }, [hand, settings.difficulty, settings.soundEnabled, recordCompletedHand]);

  // Bot turn orchestration via Web Worker
  useEffect(() => {
    if (mode !== 'play' || hand.result || hand.toAct !== 1) {
      setBotThinking(false);
      return;
    }

    let cancelled = false;
    setBotThinking(true);
    const startedAt = Date.now();

    engineClient
      .getBotAction(hand, settings.difficulty)
      .then((botAct) => {
        if (cancelled) return;
        const elapsed = Date.now() - startedAt;
        const delay = Math.max(0, 360 - elapsed);
        window.setTimeout(() => {
          if (cancelled) return;
          setBotThinking(false);
          if (botAct.type === 'fold') playSound('fold', settings.soundEnabled);
          else if (botAct.type === 'check') playSound('check', settings.soundEnabled);
          else playSound('chip', settings.soundEnabled);

          setHand((cur) => {
            if (cur.result || cur.toAct !== 1) return cur;
            return applyAction(cur, botAct);
          });
        }, delay);
      })
      .catch(() => {
        if (!cancelled) setBotThinking(false);
      });

    return () => {
      cancelled = true;
    };
  }, [hand, mode, settings.difficulty, settings.soundEnabled]);

  // Live Coach computation (when Coach Drawer is open OR live hint pill is enabled)
  useEffect(() => {
    if (mode !== 'play' || hand.result || hand.toAct !== 0) {
      setCoachAnalysis(null);
      setCoachLoading(false);
      return;
    }
    if (!coachOpen && !settings.showLiveCoachHint) {
      return;
    }

    let cancelled = false;
    setCoachLoading(true);
    engineClient
      .analyzeSpot(hand, 0, coachOpen ? 650 : 320)
      .then((res) => {
        if (!cancelled) {
          setCoachAnalysis(res);
          setCoachLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setCoachLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [hand, mode, coachOpen, settings.showLiveCoachHint]);

  const handleHeroAction = useCallback(
    (action: PlayerAction) => {
      if (hand.result || hand.toAct !== 0) return;
      if (action.type === 'fold') playSound('fold', settings.soundEnabled);
      else if (action.type === 'check') playSound('check', settings.soundEnabled);
      else playSound('chip', settings.soundEnabled);
      setHand((cur) => {
        if (cur.result || cur.toAct !== 0) return cur;
        return applyAction(cur, action);
      });
    },
    [hand.result, hand.toAct, settings.soundEnabled],
  );

  const handleNextHand = useCallback(() => {
    playSound('deal', settings.soundEnabled);
    setHand((cur) => {
      const cfg = configFromSettings(settings);
      let s0 = cur.players[0].stack;
      let s1 = cur.players[1].stack;
      if (cfg.format === 'cash') {
        if (s0 <= 0) s0 = cfg.startingStack;
        if (s1 <= 0) s1 = cfg.startingStack;
      }
      return makeFreshAiHand(
        settings,
        cur.handNumber + 1,
        otherSeat(cur.buttonSeat),
        [s0, s1],
      );
    });
  }, [settings]);

  const handleRematch = useCallback(
    (nextSettings: AppSettings = settings) => {
      playSound('deal', nextSettings.soundEnabled);
      const stack = nextSettings.startingBB * 2;
      setMatchWinner(null);
      setHand(makeFreshAiHand(nextSettings, 1, 0, [stack, stack]));
    },
    [settings],
  );

  const handleSaveSettings = (next: AppSettings, resetTable: boolean) => {
    setSettings(next);
    saveSettings(next);
    setSettingsOpen(false);
    if (resetTable) {
      handleRematch(next);
    } else {
      // Update player display name live
      setHand((cur) => ({
        ...cur,
        players: [
          { ...cur.players[0], name: next.playerName.trim() || 'Hero' },
          cur.players[1],
        ],
      }));
    }
  };

  const botMeta = BOT_NAMES[settings.difficulty];

  return (
    <div className="h-full w-full flex flex-col bg-[#13161c] text-[#f4f4f6] overflow-hidden">
      <TopBar
        mode={mode}
        onSelectMode={setMode}
        netBB={stats.netBB}
        savedHandsCount={savedHands.length}
        onlineConnected={onlineConnected}
        onOpenReview={() => {
          setReviewHandId(savedHands[0]?.id ?? null);
          setReviewOpen(true);
        }}
        onOpenStats={() => setStatsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {mode === 'play' && (
        <PokerTable
          hand={hand}
          heroSeat={0}
          fourColor={settings.fourColor}
          displayBB={settings.displayBB}
          opponentSubtitle={`${botMeta.tag} · ${settings.format === 'sng' ? 'SNG' : 'Cash'}`}
          isOpponentThinking={botThinking}
          canReviewHand={savedHands.length > 0}
          showCoachButton
          liveCoachHint={settings.showLiveCoachHint ? coachAnalysis : null}
          matchWinner={matchWinner}
          onAction={handleHeroAction}
          onNextHand={handleNextHand}
          onRematch={() => handleRematch()}
          onOpenCoach={() => setCoachOpen(true)}
          onReviewCurrentHand={() => {
            setReviewHandId(latestSavedIdRef.current ?? savedHands[0]?.id ?? null);
            setReviewOpen(true);
          }}
        />
      )}

      {mode === 'online' && (
        <OnlineH2H
          playerName={settings.playerName}
          fourColor={settings.fourColor}
          displayBB={settings.displayBB}
          initialRoomCode={initialRoom}
          onConnectionChange={setOnlineConnected}
          onHandCompleted={(completed, seat, oppName) =>
            recordCompletedHand(completed, seat, oppName, 'online')
          }
        />
      )}

      {mode === 'trainer' && <SpotTrainer fourColor={settings.fourColor} />}

      {mode === 'ranges' && <PreflopCharts />}

      {coachOpen && (
        <CoachDrawer
          analysis={coachAnalysis}
          loading={coachLoading}
          onApplyAction={hand.toAct === 0 && !hand.result ? handleHeroAction : undefined}
          onClose={() => setCoachOpen(false)}
        />
      )}

      {reviewOpen && (
        <HandReviewModal
          hands={savedHands}
          initialHandId={reviewHandId}
          fourColor={settings.fourColor}
          onClose={() => setReviewOpen(false)}
        />
      )}

      {statsOpen && (
        <StatsModal
          stats={stats}
          onReset={() => {
            setStats(EMPTY_STATS);
            saveStats(EMPTY_STATS);
          }}
          onClose={() => setStatsOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onSave={handleSaveSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
