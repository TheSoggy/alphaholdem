import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Flame,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Target,
  XCircle,
} from 'lucide-react';
import { auditPlayerAction } from '../engine/coach';
import type { ActionAudit, CoachCandidate } from '../engine/coach';
import { formatPotChips } from '../engine/game';
import type {
  SpotBoardTexture,
  SpotCategory,
  SpotFilter,
  SpotPosition,
  SpotPotType,
  SpotStackDepth,
  TrainingSpot,
} from '../engine/spots';
import { engineClient } from '../worker/engineClient';
import { PlayingCard } from './PlayingCard';

interface SpotTrainerProps {
  fourColor: boolean;
}

const CATEGORIES: { id: SpotCategory; label: string }[] = [
  { id: 'all', label: 'All Streets' },
  { id: 'preflop', label: 'Preflop' },
  { id: 'flop', label: 'Flop' },
  { id: 'turn', label: 'Turn' },
  { id: 'river', label: 'River' },
];

const POT_TYPES: { id: SpotPotType; label: string }[] = [
  { id: 'all', label: 'Any Pot' },
  { id: 'srp', label: 'SRP' },
  { id: '3bp', label: '3-Bet Pot' },
];

const POSITIONS: { id: SpotPosition; label: string }[] = [
  { id: 'all', label: 'Both Pos' },
  { id: 'ip', label: 'BTN (IP)' },
  { id: 'oop', label: 'BB (OOP)' },
];

const STACKS: { id: SpotStackDepth; label: string }[] = [
  { id: 'all', label: 'Any BB' },
  { id: 25, label: '25bb' },
  { id: 50, label: '50bb' },
  { id: 100, label: '100bb' },
];

const TEXTURES: { id: SpotBoardTexture; label: string }[] = [
  { id: 'all', label: 'Any Board' },
  { id: 'dry', label: 'Dry' },
  { id: 'wet', label: 'Wet' },
  { id: 'paired', label: 'Paired' },
  { id: 'monotone', label: 'Monotone' },
];

export const SpotTrainer: React.FC<SpotTrainerProps> = ({ fourColor }) => {
  const [category, setCategory] = useState<SpotCategory>('all');
  const [potType, setPotType] = useState<SpotPotType>('all');
  const [position, setPosition] = useState<SpotPosition>('all');
  const [stackDepth, setStackDepth] = useState<SpotStackDepth>('all');
  const [texture, setTexture] = useState<SpotBoardTexture>('all');
  const [showFilters, setShowFilters] = useState(true);

  const [spot, setSpot] = useState<TrainingSpot | null>(null);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<CoachCandidate | null>(null);
  const [audit, setAudit] = useState<ActionAudit | null>(null);

  const [solved, setSolved] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [streak, setStreak] = useState(0);
  const [totalEvLoss, setTotalEvLoss] = useState(0);

  const activeFilter: SpotFilter = useMemo(
    () => ({
      street: category,
      potType,
      position,
      stackDepth,
      texture: category === 'preflop' ? 'all' : texture,
    }),
    [category, potType, position, stackDepth, texture],
  );

  const activeFilterCount =
    (potType !== 'all' ? 1 : 0) +
    (position !== 'all' ? 1 : 0) +
    (stackDepth !== 'all' ? 1 : 0) +
    (category !== 'preflop' && texture !== 'all' ? 1 : 0);

  const loadNextSpot = useCallback((flt: SpotFilter) => {
    setLoading(true);
    setPicked(null);
    setAudit(null);
    engineClient
      .generateSpot(flt.street, Date.now() ^ Math.floor(Math.random() * 1e9), flt)
      .then((next) => {
        setSpot(next);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadNextSpot(activeFilter);
  }, [activeFilter, loadNextSpot]);

  const shuffledCandidates = useMemo(() => {
    if (!spot) return [];
    const arr = [...spot.analysis.candidates];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }, [spot?.id]);

  const handleChoose = (cand: CoachCandidate) => {
    if (!spot || picked) return;
    const res = auditPlayerAction(spot.analysis, {
      type: cand.action.type,
      streetTotal: cand.action.amount,
    });
    setPicked(cand);
    setAudit(res);
    setSolved((s) => s + 1);
    const isGood = res.grade === 'Best' || res.grade === 'Good';
    if (isGood) {
      setCorrect((c) => c + 1);
      setStreak((st) => st + 1);
    } else {
      setStreak(0);
    }
    setTotalEvLoss((e) => Math.round((e + res.evLossBB) * 100) / 100);
  };

  const accuracy = solved > 0 ? Math.round((correct / solved) * 100) : 0;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3">
      <div className="max-w-2xl mx-auto space-y-2.5 pb-20 sm:pb-6">
        {/* Top Controls + Scorebar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10 overflow-x-auto">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategory(c.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer ${
                  category === c.id
                    ? 'bg-[#f5c430] text-[#13161c]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 text-xs font-bold">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer ${
                activeFilterCount > 0
                  ? 'bg-sky-500/15 border-sky-400/40 text-sky-300'
                  : 'bg-[#1c2029] border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </button>
            <span className="px-2.5 py-1 rounded-lg bg-[#1c2029] border border-white/10 text-emerald-400 tabular-nums">
              {accuracy}% ({correct}/{solved})
            </span>
            <span className="px-2 py-1 rounded-lg bg-[#1c2029] border border-white/10 text-amber-300 flex items-center gap-1 tabular-nums">
              <Flame className="w-3.5 h-3.5" />
              {streak}
            </span>
            <span className="hidden sm:inline-block px-2.5 py-1 rounded-lg bg-[#1c2029] border border-white/10 text-slate-300 tabular-nums">
              -{totalEvLoss.toFixed(1)}bb
            </span>
          </div>
        </div>

        {/* Granular GTO Drill Filter Bar */}
        {showFilters && (
          <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-2.5 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Pot Type */}
              <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                {POT_TYPES.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPotType(p.id)}
                    className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                      potType === p.id
                        ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* Position */}
              <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                {POSITIONS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPosition(p.id)}
                    className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                      position === p.id
                        ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* Stack Depth */}
              <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                {STACKS.map((s) => (
                  <button
                    key={String(s.id)}
                    type="button"
                    onClick={() => setStackDepth(s.id)}
                    className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                      stackDepth === s.id
                        ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {/* Board Texture (for postflop / all) */}
              {category !== 'preflop' && (
                <div className="flex items-center gap-0.5 bg-[#13161c] p-0.5 rounded-lg border border-white/8">
                  {TEXTURES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTexture(t.id)}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                        texture === t.id
                          ? 'bg-purple-500/25 text-purple-200 border border-purple-400/40'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              )}

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPotType('all');
                    setPosition('all');
                    setStackDepth('all');
                    setTexture('all');
                  }}
                  className="text-[11px] font-bold text-slate-400 hover:text-white px-2 py-1 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        )}

        {/* Spot Card */}
        {loading || !spot ? (
          <div className="rounded-3xl bg-[#1c2029] border border-white/10 py-20 flex flex-col items-center justify-center gap-2 text-slate-400">
            <Loader2 className="w-6 h-6 animate-spin text-[#f5c430]" />
            <span className="text-xs font-semibold">Generating filtered HUNL spot & GTO EVs...</span>
          </div>
        ) : (
          <div className="rounded-3xl bg-[#1c2029] border border-white/10 overflow-hidden">
            {/* Spot Header */}
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-[#171b23]">
              <div>
                <div className="flex items-center gap-1.5">
                  <Target className="w-4 h-4 text-[#f5c430]" />
                  <h2 className="text-sm sm:text-base font-bold text-white">{spot.title}</h2>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">{spot.subtitle}</p>
              </div>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {(spot.tags ?? []).map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 rounded-full bg-white/8 text-[10px] font-bold text-slate-200"
                  >
                    {tag}
                  </span>
                ))}
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-bold uppercase text-emerald-300">
                  {spot.category}
                </span>
              </div>
            </div>

            {/* Felt Preview */}
            <div className="felt-oval mx-3 sm:mx-4 my-3 rounded-3xl border border-white/12 p-4 flex flex-col items-center gap-3">
              {/* Pot & Facing Bet */}
              <div className="flex items-center gap-2 flex-wrap justify-center">
                <span className="px-3 py-1 rounded-full bg-black/40 border border-[#f5c430]/35 text-xs font-black text-[#f5c430] tabular-nums">
                  Pot {formatPotChips(spot.state.pot, spot.state.bigBlind)}
                </span>
                {spot.state.currentBet > spot.state.players[spot.heroSeat].streetBet && (
                  <span className="px-3 py-1 rounded-full bg-rose-500/20 border border-rose-400/40 text-xs font-bold text-rose-200 tabular-nums">
                    Facing{' '}
                    {formatPotChips(
                      spot.state.currentBet - spot.state.players[spot.heroSeat].streetBet,
                      spot.state.bigBlind,
                    )}
                  </span>
                )}
                <span className="px-2.5 py-1 rounded-full bg-black/35 text-xs font-semibold text-slate-200 tabular-nums">
                  SPR {spot.analysis.spr}
                </span>
              </div>

              {/* Board */}
              <div className="flex items-center justify-center gap-1.5 sm:gap-2">
                {[0, 1, 2, 3, 4].map((i) =>
                  spot.state.board[i] !== undefined ? (
                    <PlayingCard
                      key={i}
                      card={spot.state.board[i]}
                      size="board"
                      fourColor={fourColor}
                      noAnimate
                    />
                  ) : (
                    <PlayingCard key={i} emptySlot size="board" />
                  ),
                )}
              </div>

              {/* Hero Cards */}
              <div className="flex items-center gap-3 pt-1">
                <div className="flex gap-1.5">
                  <PlayingCard
                    card={spot.state.players[spot.heroSeat].holeCards![0]}
                    size="hero"
                    fourColor={fourColor}
                    noAnimate
                  />
                  <PlayingCard
                    card={spot.state.players[spot.heroSeat].holeCards![1]}
                    size="hero"
                    fourColor={fourColor}
                    noAnimate
                  />
                </div>
                <div className="text-left">
                  <div className="text-xs font-bold text-[#f5c430]">
                    Hero ({spot.heroSeat === spot.state.buttonSeat ? 'BTN · IP' : 'BB · OOP'})
                  </div>
                  <div className="text-xs text-white font-semibold">
                    {spot.analysis.handLabel}
                  </div>
                  {spot.analysis.drawLabel && (
                    <div className="text-[11px] text-emerald-300 font-medium">
                      {spot.analysis.drawLabel}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Action History Pill Strip */}
            <div className="px-4 pb-2 flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                Line:
              </span>
              {spot.state.actions
                .filter((a) => a.type !== 'post_sb' && a.type !== 'post_bb')
                .slice(-6)
                .map((a) => (
                  <span
                    key={a.id}
                    className="px-2 py-0.5 rounded bg-white/8 text-[11px] text-slate-200"
                  >
                    <span className="text-slate-400">
                      {a.seat === spot.heroSeat ? 'Hero' : 'Vil'}:
                    </span>{' '}
                    {a.type}
                    {a.added > 0 ? ` ${formatPotChips(a.streetTotal, spot.state.bigBlind)}` : ''}
                  </span>
                ))}
            </div>

            {/* Candidate Choices (randomized order) */}
            <div className="p-4 pt-2 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {shuffledCandidates.map((cand) => {
                  const isPicked = picked?.id === cand.id;
                  const revealed = picked !== null;
                  const freqPct = Math.round(cand.freq * 100);
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      disabled={revealed}
                      onClick={() => handleChoose(cand)}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:cursor-default ${
                        !revealed
                          ? 'bg-[#13161c] hover:bg-white/8 border-white/12 hover:border-[#f5c430]/50'
                          : cand.isBest
                            ? 'bg-emerald-500/15 border-emerald-400/60'
                            : isPicked
                              ? 'bg-rose-500/15 border-rose-400/60'
                              : 'bg-[#13161c]/70 border-white/8 opacity-75'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-white flex items-center gap-1.5">
                          {revealed && cand.isBest && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                          )}
                          {revealed && isPicked && !cand.isBest && (
                            <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                          )}
                          {cand.label}
                        </span>
                        {revealed && (
                          <span className="text-xs font-black tabular-nums text-slate-200">
                            {cand.evBB >= 0 ? '+' : ''}
                            {cand.evBB.toFixed(2)} bb · {freqPct}%
                          </span>
                        )}
                      </div>
                      {revealed && (
                        <div className="mt-2 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                          <div
                            className={`h-full ${cand.isBest ? 'bg-emerald-400' : 'bg-sky-400/70'}`}
                            style={{ width: `${Math.max(2, freqPct)}%` }}
                          />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Feedback Banner + Next Spot */}
              {picked && audit && (
                <div className="rounded-2xl bg-[#13161c] border border-white/12 p-3.5 space-y-2.5 animate-sheet-up">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-[#f5c430]" />
                      <span className="text-sm font-black text-white">
                        {audit.grade}
                        {audit.evLossBB > 0
                          ? ` (-${audit.evLossBB.toFixed(2)} bb vs best)`
                          : ' — Optimal line!'}
                      </span>
                    </div>
                    <span className="text-xs font-semibold text-emerald-300 tabular-nums">
                      Equity vs Range: {spot.analysis.equityPct}%
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {spot.analysis.summary}
                  </p>
                  <button
                    type="button"
                    onClick={() => loadNextSpot(activeFilter)}
                    className="w-full py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm flex items-center justify-center gap-1 cursor-pointer"
                  >
                    Next Spot <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
