import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { auditPlayerAction } from './engine/coach';
import type { CoachAnalysis, CoachMode } from './engine/coach';
import {
  createEmptyOpponentProfile,
  FIXED_ARCHETYPE_PROFILES,
  generateLeakReport,
  OPPONENT_ARCHETYPES,
  updateOpponentProfile,
} from './engine/exploiter';
import type { OpponentProfile } from './engine/exploiter';
import { applyAction, createHand, otherSeat } from './engine/game';
import type {
  HandState,
  PlayerAction,
  SavedHand,
  SeatIndex,
  SessionStats,
  TableConfig,
} from './engine/types';
import { EMPTY_STATS } from './engine/types';
import { PokerTable } from './components/PokerTable';
import type { LiveGradeToast } from './components/PokerTable';
import type { SpotLabPreset } from './components/SpotLab';
import { MobileBottomNav, TopBar } from './components/TopBar';
import type { AppMode } from './components/TopBar';
import { isValidSyncKey, normalizeSyncKey, pullCloudSync, pushCloudSync } from './net/syncClient';
import { decodeHandFromShareParam } from './utils/handShare';
import { playSound } from './utils/sound';
import {
  loadOpponentProfile,
  loadSavedHands,
  loadSettings,
  loadStats,
  persistSavedHands,
  recordLiveDecisionGrade,
  saveOpponentProfile,
  saveSettings,
  saveStats,
  updateStatsWithHand,
} from './utils/storage';
import type { AppSettings } from './utils/storage';
import { engineClient } from './worker/engineClient';

// Code-split heavy non-default views & modals so initial mobile startup bundle stays ultra-light!
const CoachDrawer = lazy(() =>
  import('./components/CoachDrawer').then((m) => ({ default: m.CoachDrawer })),
);
const HandReviewModal = lazy(() =>
  import('./components/HandReviewModal').then((m) => ({ default: m.HandReviewModal })),
);
const OnlineH2H = lazy(() =>
  import('./components/OnlineH2H').then((m) => ({ default: m.OnlineH2H })),
);
const PreflopCharts = lazy(() =>
  import('./components/PreflopCharts').then((m) => ({ default: m.PreflopCharts })),
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const SixMaxTable = lazy(() =>
  import('./components/SixMaxTable').then((m) => ({ default: m.SixMaxTable })),
);
const SpotLab = lazy(() =>
  import('./components/SpotLab').then((m) => ({ default: m.SpotLab })),
);
const SpotTrainer = lazy(() =>
  import('./components/SpotTrainer').then((m) => ({ default: m.SpotTrainer })),
);
const StatsModal = lazy(() =>
  import('./components/StatsModal').then((m) => ({ default: m.StatsModal })),
);

const LazyFallback = (
  <div className="flex-1 flex items-center justify-center gap-2 text-xs text-slate-400">
    <Loader2 className="w-5 h-5 animate-spin text-[#f5c430]" />
    <span>Loading module...</span>
  </div>
);

function configFromSettings(s: AppSettings, handNumber = 1): TableConfig {
  const isBombPot = s.bombPotEvery > 0 && handNumber > 0 && handNumber % s.bombPotEvery === 0;
  return {
    format: s.format,
    smallBlind: 1,
    bigBlind: 2,
    startingStack: s.startingBB * 2,
    autoTopUp: s.format === 'cash' ? s.autoTopUp : false,
    sngHandsPerLevel: 8,
    runItTwice: s.runItTwice,
    bbAnte: s.bbAnte,
    straddle: s.straddleEnabled,
    bombPot: isBombPot,
  };
}

function getInitialUrlParams(): {
  room: string | null;
  multi: string | null;
  sharedHand: SavedHand | null;
} {
  try {
    const params = new URLSearchParams(window.location.search);
    const roomRaw = params.get('room');
    const multiRaw = params.get('multi');
    const handRaw = params.get('hand');
    return {
      room: roomRaw && roomRaw.trim().length >= 3 ? roomRaw.trim().toUpperCase() : null,
      multi: multiRaw && multiRaw.trim().length >= 3 ? multiRaw.trim().toUpperCase() : null,
      sharedHand: handRaw ? decodeHandFromShareParam(handRaw) : null,
    };
  } catch {
    return { room: null, multi: null, sharedHand: null };
  }
}

function makeFreshAiHand(
  settings: AppSettings,
  handNumber: number,
  buttonSeat: SeatIndex,
  stacks: [number, number],
): HandState {
  const bot = OPPONENT_ARCHETYPES[settings.difficulty];
  return createHand({
    handNumber,
    config: configFromSettings(settings, handNumber),
    buttonSeat,
    stacks,
    names: [settings.playerName.trim() || 'Hero', bot.name],
  });
}

export function App() {
  const initialUrl = useMemo(() => getInitialUrlParams(), []);
  const initialRoom = initialUrl.room;
  const initialMulti = initialUrl.multi;
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [mode, setMode] = useState<AppMode>(initialRoom || initialMulti ? 'online' : 'play');
  const [playVariant, setPlayVariant] = useState<'hu' | '6max'>('hu');
  const [neuralReady, setNeuralReady] = useState(false);
  const [spotLabPreset, setSpotLabPreset] = useState<SpotLabPreset | null>(null);

  const [hand, setHand] = useState<HandState>(() => {
    const init = loadSettings();
    const stack = init.startingBB * 2;
    return makeFreshAiHand(init, 1, 0, [stack, stack]);
  });
  const [matchWinner, setMatchWinner] = useState<SeatIndex | null>(null);
  const [botThinking, setBotThinking] = useState(false);

  const [savedHands, setSavedHands] = useState<SavedHand[]>(() => {
    const loaded = loadSavedHands();
    if (initialUrl.sharedHand) {
      return [initialUrl.sharedHand, ...loaded].slice(0, 80);
    }
    return loaded;
  });
  const [stats, setStats] = useState<SessionStats>(() => loadStats());
  const [heroProfile, setHeroProfile] = useState<OpponentProfile>(() => loadOpponentProfile());

  const [coachOpen, setCoachOpen] = useState(false);
  const [coachMode, setCoachMode] = useState<CoachMode>('gto');
  const [coachLoading, setCoachLoading] = useState(false);
  const [coachAnalysis, setCoachAnalysis] = useState<CoachAnalysis | null>(null);
  const [liveGradeToast, setLiveGradeToast] = useState<LiveGradeToast | null>(null);
  const gradeToastTimerRef = useRef<number | null>(null);

  const [reviewOpen, setReviewOpen] = useState(Boolean(initialUrl.sharedHand));
  const [reviewHandId, setReviewHandId] = useState<string | null>(
    initialUrl.sharedHand?.id ?? null,
  );
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsInitialTab, setStatsInitialTab] = useState<'hud' | 'leaks'>('hud');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [onlineConnected, setOnlineConnected] = useState(false);

  const recordedHandKeyRef = useRef<string>('');
  const latestSavedIdRef = useRef<string | null>(null);

  // Load quantized Int8 Deep-CFR models (`holdem_100bb.bin` & `holdem_25bb.bin`) inside Web Worker on boot
  useEffect(() => {
    engineClient
      .initModels()
      .then((loaded) => {
        if (loaded.length > 0) setNeuralReady(true);
      })
      .catch(() => {});
  }, []);

  const leaksCount = useMemo(() => generateLeakReport(heroProfile).length, [heroProfile]);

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

      // Update Hero's persistent Bayesian Opponent Profile so Adaptive Shark learns Hero's real leaks!
      setHeroProfile((prev) => {
        const next = updateOpponentProfile(prev, completed, heroSeat);
        saveOpponentProfile(next);
        return next;
      });
    },
    [],
  );

  // Background Cloud Sync whenever stats/hands update and a valid syncKey is configured
  const syncKeyRef = useRef(settings.syncKey);
  syncKeyRef.current = settings.syncKey;
  const syncTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const key = normalizeSyncKey(settings.syncKey);
    if (!isValidSyncKey(key)) return;
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      void pushCloudSync(key, {
        stats,
        heroProfile,
        savedHands,
        settings,
      });
    }, 1500);
    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    };
  }, [stats, heroProfile, savedHands, settings]);

  const handleImportHands = useCallback((imported: SavedHand[]) => {
    setSavedHands((prev) => {
      const next = [...imported, ...prev].slice(0, 80);
      persistSavedHands(next);
      return next;
    });
  }, []);

  const handleSyncPush = useCallback(
    async (syncKey: string, draftSettings: AppSettings): Promise<string> => {
      const clean = normalizeSyncKey(syncKey);
      const nextSettings = { ...draftSettings, syncKey: clean };
      setSettings(nextSettings);
      saveSettings(nextSettings);
      const res = await pushCloudSync(clean, {
        stats,
        heroProfile,
        savedHands,
        settings: nextSettings,
      });
      if (!res.ok) return `Push failed: ${res.error ?? 'Unknown error'}`;
      return `Synced ${savedHands.length} hands & ${stats.hands} tracked spots to cloud.`;
    },
    [stats, heroProfile, savedHands],
  );

  const handleSyncPull = useCallback(async (syncKey: string): Promise<string> => {
    const clean = normalizeSyncKey(syncKey);
    const res = await pullCloudSync(clean);
    if (!res.ok) return `Pull failed: ${res.error ?? 'Unknown error'}`;
    if (!res.found || !res.data) return 'No cloud vault found for this Sync Key yet.';

    const d = res.data;
    if (d.stats) {
      const mergedStats = { ...EMPTY_STATS, ...d.stats };
      setStats(mergedStats);
      saveStats(mergedStats);
    }
    if (d.heroProfile) {
      const mergedProfile = { ...createEmptyOpponentProfile(), ...d.heroProfile };
      setHeroProfile(mergedProfile);
      saveOpponentProfile(mergedProfile);
    }
    if (Array.isArray(d.savedHands)) {
      setSavedHands(d.savedHands);
      persistSavedHands(d.savedHands);
    }
    setSettings((prev) => {
      const merged = { ...prev, ...(d.settings ?? {}), syncKey: clean };
      saveSettings(merged);
      return merged;
    });
    return `Restored ${d.savedHands?.length ?? 0} hands & ${d.stats?.hands ?? 0} tracked spots from cloud!`;
  }, []);

  // Record finished AI hand + sound + SNG bustout check
  useEffect(() => {
    if (!hand.result) return;
    const key = `${hand.handNumber}_${hand.actions.length}`;
    if (recordedHandKeyRef.current === key) return;
    recordedHandKeyRef.current = key;

    const heroWon = hand.result.winners.includes(0);
    playSound(heroWon ? 'win' : 'lose', settings.soundEnabled);

    recordCompletedHand(hand, 0, OPPONENT_ARCHETYPES[settings.difficulty].name, 'ai');

    if (hand.config.format === 'sng') {
      if (hand.players[0].stack <= 0) setMatchWinner(1);
      else if (hand.players[1].stack <= 0) setMatchWinner(0);
    }
  }, [hand, settings.difficulty, settings.soundEnabled, recordCompletedHand]);

  // Bot turn orchestration via Web Worker (Deep-CFR Neural + Bayesian Exploiter)
  useEffect(() => {
    if (mode !== 'play' || hand.result || hand.toAct !== 1) {
      setBotThinking(false);
      return;
    }

    let cancelled = false;
    setBotThinking(true);
    const startedAt = Date.now();

    engineClient
      .getBotAction(hand, settings.difficulty, heroProfile, settings.exploitStrength)
      .then((botAct) => {
        if (cancelled) return;
        const elapsed = Date.now() - startedAt;
        const delay = Math.max(0, 340 - elapsed);
        window.setTimeout(() => {
          if (cancelled) return;
          setBotThinking(false);
          if (botAct.type === 'fold') playSound('fold', settings.soundEnabled);
          else if (botAct.type === 'check') playSound('check', settings.soundEnabled);
          else if (botAct.type === 'all_in') playSound('all_in', settings.soundEnabled);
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
  }, [hand, mode, settings.difficulty, settings.exploitStrength, settings.soundEnabled, heroProfile]);

  // Live Coach computation (supports both Pure GTO and Exploitative counter vs current opponent!)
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
    const oppProfileForCoach =
      settings.difficulty === 'nit' ||
      settings.difficulty === 'station' ||
      settings.difficulty === 'maniac'
        ? FIXED_ARCHETYPE_PROFILES[settings.difficulty]
        : FIXED_ARCHETYPE_PROFILES.gto;

    engineClient
      .analyzeSpot(hand, 0, {
        iterations: coachOpen ? 20000 : 6000,
        mode: coachMode,
        villainProfile: oppProfileForCoach,
      })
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
  }, [hand, mode, coachOpen, coachMode, settings.showLiveCoachHint, settings.difficulty, neuralReady]);

  const handleHeroAction = useCallback(
    (action: PlayerAction) => {
      if (hand.result || hand.toAct !== 0) return;
      if (action.type === 'fold') playSound('fold', settings.soundEnabled);
      else if (action.type === 'check') playSound('check', settings.soundEnabled);
      else if (action.type === 'all_in') playSound('all_in', settings.soundEnabled);
      else playSound('chip', settings.soundEnabled);

      const preState = hand;
      if (settings.liveGradeToast && preState.street !== 'showdown') {
        const street = preState.street;
        engineClient
          .analyzeSpot(preState, 0, { iterations: 4500, mode: 'gto' })
          .then((analysis) => {
            if (!analysis) return;
            const audit = auditPlayerAction(analysis, {
              type: action.type,
              streetTotal: action.amount,
            });
            setLiveGradeToast({
              id: Date.now(),
              grade: audit.grade,
              evLossBB: audit.evLossBB,
              bestLabel: analysis.recommended.label,
            });
            if (gradeToastTimerRef.current) window.clearTimeout(gradeToastTimerRef.current);
            gradeToastTimerRef.current = window.setTimeout(() => setLiveGradeToast(null), 2800);
            const isOptimal = audit.grade === 'Best' || audit.grade === 'Good';
            setStats((prev) => {
              const next = recordLiveDecisionGrade(prev, street, isOptimal, audit.evLossBB);
              saveStats(next);
              return next;
            });
          })
          .catch(() => {});
      }

      setHand((cur) => {
        if (cur.result || cur.toAct !== 0) return cur;
        return applyAction(cur, action);
      });
    },
    [hand, settings.soundEnabled, settings.liveGradeToast],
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
      setHand((cur) => ({
        ...cur,
        players: [
          { ...cur.players[0], name: next.playerName.trim() || 'Hero' },
          cur.players[1],
        ],
      }));
    }
  };

  const handleOpenInSpotLab = useCallback((preset: SpotLabPreset) => {
    setSpotLabPreset(preset);
    setMode('lab');
  }, []);

  const handleOpenCurrentHandInLab = useCallback(() => {
    const hole = hand.players[0].holeCards;
    if (!hole) return;
    const bb = hand.bigBlind;
    const effRaw = Math.min(hand.startingStacks[0], hand.startingStacks[1]) / bb;
    const effStackBB: 25 | 50 | 100 | 200 =
      effRaw <= 36 ? 25 : effRaw <= 72 ? 50 : effRaw <= 145 ? 100 : 200;
    const facing = Math.max(0, (hand.currentBet - hand.players[0].streetBet) / bb);
    handleOpenInSpotLab({
      id: Date.now(),
      heroCards: hole,
      board: hand.board.slice(0, 5),
      heroIsBtn: hand.buttonSeat === 0,
      effStackBB,
      potBB: Math.max(2, Math.round(hand.pot / bb)),
      facingBetBB: Math.round(facing),
      initialTab: hand.board.length >= 3 ? 'range' : 'hero',
    });
  }, [hand, handleOpenInSpotLab]);

  const botMeta = OPPONENT_ARCHETYPES[settings.difficulty];

  return (
    <div
      data-felt={settings.feltTheme ?? 'emerald'}
      className="h-full w-full flex flex-col bg-[#13161c] text-[#f4f4f6] overflow-hidden"
    >
      <TopBar
        mode={mode}
        onSelectMode={setMode}
        netBB={stats.netBB}
        savedHandsCount={savedHands.length}
        leaksCount={leaksCount}
        neuralReady={neuralReady}
        onlineConnected={onlineConnected}
        onOpenReview={() => {
          setReviewHandId(savedHands[0]?.id ?? null);
          setReviewOpen(true);
        }}
        onOpenStats={(tab = 'hud') => {
          setStatsInitialTab(tab);
          setStatsOpen(true);
        }}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {mode === 'play' && (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* HU vs 6-Max Cash Sub-Switcher */}
          <div className="shrink-0 flex justify-center pt-1 px-2">
            <div className="inline-flex items-center gap-0.5 bg-[#1c2029] p-0.5 rounded-lg border border-white/10">
              <button
                type="button"
                onClick={() => setPlayVariant('hu')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                  playVariant === 'hu'
                    ? 'bg-[#f5c430] text-[#13161c]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Heads-Up (Deep-CFR)
              </button>
              <button
                type="button"
                onClick={() => setPlayVariant('6max')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                  playVariant === '6max'
                    ? 'bg-[#f5c430] text-[#13161c]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                6-Max Cash Table
              </button>
            </div>
          </div>

          {playVariant === 'hu' ? (
            <PokerTable
              hand={hand}
              heroSeat={0}
              fourColor={settings.fourColor}
              displayBB={settings.displayBB}
              allInRunoutDrama={settings.allInRunoutDrama}
              betPresets={settings.betPresets}
              showRngPill={settings.showRngPill}
              opponentSubtitle={`${botMeta.badge} · ${settings.format === 'sng' ? 'SNG' : 'Cash'}`}
              isOpponentThinking={botThinking}
              canReviewHand={savedHands.length > 0}
              showCoachButton
              liveCoachHint={settings.showLiveCoachHint ? coachAnalysis : null}
              liveGradeToast={liveGradeToast}
              matchWinner={matchWinner}
              onAction={handleHeroAction}
              onNextHand={handleNextHand}
              onRematch={() => handleRematch()}
              onOpenCoach={() => setCoachOpen(true)}
              onReviewCurrentHand={() => {
                setReviewHandId(latestSavedIdRef.current ?? savedHands[0]?.id ?? null);
                setReviewOpen(true);
              }}
              onOpenInSpotLab={handleOpenCurrentHandInLab}
            />
          ) : (
            <Suspense fallback={LazyFallback}>
              <SixMaxTable
                playerName={settings.playerName}
                startingBB={settings.startingBB}
                fourColor={settings.fourColor}
                displayBB={settings.displayBB}
                soundEnabled={settings.soundEnabled}
                betPresets={settings.betPresets}
                showRngPill={settings.showRngPill}
                autoTopUp={settings.autoTopUp}
                bbAnte={settings.bbAnte}
                straddleEnabled={settings.straddleEnabled}
                bombPotEvery={settings.bombPotEvery}
              />
            </Suspense>
          )}
        </div>
      )}

      {mode === 'online' && (
        <Suspense fallback={LazyFallback}>
          <OnlineH2H
            playerName={settings.playerName}
            fourColor={settings.fourColor}
            displayBB={settings.displayBB}
            allInRunoutDrama={settings.allInRunoutDrama}
            initialRoomCode={initialRoom}
            initialMultiCode={initialMulti}
            onConnectionChange={setOnlineConnected}
            onHandCompleted={(completed, seat, oppName) =>
              recordCompletedHand(completed, seat, oppName, 'online')
            }
          />
        </Suspense>
      )}

      {mode === 'trainer' && (
        <Suspense fallback={LazyFallback}>
          <SpotTrainer
            fourColor={settings.fourColor}
            playerName={settings.playerName}
            heroProfile={heroProfile}
            onOpenInSpotLab={handleOpenInSpotLab}
          />
        </Suspense>
      )}

      {mode === 'lab' && (
        <Suspense fallback={LazyFallback}>
          <SpotLab
            fourColor={settings.fourColor}
            heroProfile={heroProfile}
            initialSpot={spotLabPreset}
          />
        </Suspense>
      )}

      {mode === 'ranges' && (
        <Suspense fallback={LazyFallback}>
          <PreflopCharts />
        </Suspense>
      )}

      {/* Mobile-only Thumb Bottom Tab Bar */}
      <MobileBottomNav
        mode={mode}
        onlineConnected={onlineConnected}
        onSelectMode={setMode}
      />

      <Suspense fallback={null}>
        {coachOpen && (
          <CoachDrawer
            analysis={coachAnalysis}
            loading={coachLoading}
            coachMode={coachMode}
            opponentLabel={botMeta.name}
            onChangeMode={setCoachMode}
            onApplyAction={hand.toAct === 0 && !hand.result ? handleHeroAction : undefined}
            onClose={() => setCoachOpen(false)}
          />
        )}

        {reviewOpen && (
          <HandReviewModal
            hands={savedHands}
            initialHandId={reviewHandId}
            fourColor={settings.fourColor}
            onImportHands={handleImportHands}
            onOpenInSpotLab={handleOpenInSpotLab}
            onClose={() => setReviewOpen(false)}
          />
        )}

        {statsOpen && (
          <StatsModal
            stats={stats}
            heroProfile={heroProfile}
            initialTab={statsInitialTab}
            onResetStats={() => {
              setStats(EMPTY_STATS);
              saveStats(EMPTY_STATS);
            }}
            onResetProfile={() => {
              const empty = createEmptyOpponentProfile();
              setHeroProfile(empty);
              saveOpponentProfile(empty);
            }}
            onClose={() => setStatsOpen(false)}
          />
        )}

        {settingsOpen && (
          <SettingsModal
            settings={settings}
            onSave={handleSaveSettings}
            onSyncPush={handleSyncPush}
            onSyncPull={handleSyncPull}
            onClose={() => setSettingsOpen(false)}
          />
        )}
      </Suspense>
    </div>
  );
}

export default App;
