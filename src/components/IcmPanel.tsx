import React, { useMemo, useState } from 'react';
import { CheckCircle2, ChevronRight, Sparkles, Trophy, XCircle } from 'lucide-react';
import { ALL_HAND_CLASSES, matrixCellLabel } from '../engine/cards';
import {
  computeIcmBubbleFactor,
  computeIcmEquities,
  ICM_PAYOUT_PRESETS,
  solveIcmPushFold,
} from '../engine/icm';
import type { IcmPosition, IcmSpotMode } from '../engine/icm';

const POSITIONS: IcmPosition[] = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];

export const IcmPanel: React.FC = () => {
  const [presetId, setPresetId] = useState<string>('bubble4');
  const [stacks, setStacks] = useState<number[]>([12, 28, 22, 10]);
  const [heroIdx, setHeroIdx] = useState<number>(0);
  const [villainIdx, setVillainIdx] = useState<number>(1);
  const [mode, setMode] = useState<IcmSpotMode>('shove');
  const [position, setPosition] = useState<IcmPosition>('BTN');
  const [selectedHand, setSelectedHand] = useState<string>('A7o');

  // Mini ICM Push/Fold Quiz state
  const [quizHand, setQuizHand] = useState<string>(() => ALL_HAND_CLASSES[Math.floor(Math.random() * 169)]);
  const [quizPick, setQuizPick] = useState<'action' | 'fold' | null>(null);
  const [quizScore, setQuizScore] = useState({ right: 0, total: 0 });

  const preset =
    ICM_PAYOUT_PRESETS.find((p) => p.id === presetId) ?? ICM_PAYOUT_PRESETS[0];

  const icmEquities = useMemo(
    () => computeIcmEquities(stacks, preset.payouts),
    [stacks, preset.payouts],
  );

  const safeVilIdx = villainIdx === heroIdx ? (heroIdx + 1) % stacks.length : villainIdx;

  const bfRes = useMemo(
    () => computeIcmBubbleFactor(stacks, preset.payouts, heroIdx, safeVilIdx),
    [stacks, preset.payouts, heroIdx, safeVilIdx],
  );

  const effStackBB = Math.max(3, Math.min(20, Math.min(stacks[heroIdx] ?? 12, stacks[safeVilIdx] ?? 12)));

  const solution = useMemo(
    () =>
      solveIcmPushFold({
        stackBB: effStackBB,
        mode,
        position: mode === 'call' ? 'BB' : position,
        bubbleFactor: bfRes.bubbleFactor,
        anteBB: 1.0,
      }),
    [effStackBB, mode, position, bfRes.bubbleFactor],
  );

  const cell = solution.matrix[selectedHand];
  const quizCell = solution.matrix[quizHand];

  const handleQuizAnswer = (pick: 'action' | 'fold') => {
    if (quizPick || !quizCell) return;
    setQuizPick(pick);
    const shouldAct = quizCell.actionFreq >= 0.5;
    const ok = (pick === 'action' && shouldAct) || (pick === 'fold' && !shouldAct);
    setQuizScore((s) => ({ right: s.right + (ok ? 1 : 0), total: s.total + 1 }));
  };

  const nextQuiz = () => {
    setQuizPick(null);
    setQuizHand(ALL_HAND_CLASSES[Math.floor(Math.random() * ALL_HAND_CLASSES.length)]);
  };

  return (
    <div className="space-y-3">
      {/* Top ICM Table & Payout Controls */}
      <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Trophy className="w-4 h-4 text-[#f5c430]" />
            <span className="text-sm font-black text-white">
              Tournament ICM & Short-Stack Push/Fold Solver
            </span>
          </div>
          <div className="flex items-center gap-1 bg-[#13161c] p-0.5 rounded-lg border border-white/10">
            <button
              type="button"
              onClick={() => setMode('shove')}
              className={`px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer ${
                mode === 'shove' ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
              }`}
            >
              Shove (Push)
            </button>
            <button
              type="button"
              onClick={() => setMode('call')}
              className={`px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer ${
                mode === 'call' ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300'
              }`}
            >
              Call Shove
            </button>
          </div>
        </div>

        {/* Payout Structure Pills */}
        <div className="flex flex-wrap gap-1.5">
          {ICM_PAYOUT_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPresetId(p.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                presetId === p.id
                  ? 'bg-sky-500/25 border border-sky-400/50 text-sky-200'
                  : 'bg-[#13161c] border border-white/8 text-slate-300 hover:text-white'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Editable Player Stacks + Live Malmuth-Harville ICM $EV */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {stacks.map((st, idx) => {
            const isHero = idx === heroIdx;
            const isVil = idx === safeVilIdx;
            return (
              <div
                key={idx}
                className={`rounded-xl p-2 border space-y-1 ${
                  isHero
                    ? 'bg-[#f5c430]/12 border-[#f5c430]/55'
                    : isVil
                      ? 'bg-rose-500/12 border-rose-400/45'
                      : 'bg-[#13161c] border-white/10'
                }`}
              >
                <div className="flex items-center justify-between text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setHeroIdx(idx)}
                    className="text-white hover:underline cursor-pointer"
                  >
                    P{idx + 1} {isHero ? '(Hero)' : isVil ? '(Villain)' : ''}
                  </button>
                  <span className="text-emerald-300 tabular-nums">
                    ${icmEquities[idx]?.toFixed(1)}%
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <input
                    type="range"
                    className="bet-slider flex-1"
                    min={3}
                    max={40}
                    step={1}
                    value={st}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setStacks((prev) => prev.map((x, i) => (i === idx ? v : x)));
                    }}
                  />
                  <span className="text-[11px] font-black text-[#f5c430] tabular-nums w-8 text-right">
                    {st}bb
                  </span>
                </div>
                {!isHero && !isVil && (
                  <button
                    type="button"
                    onClick={() => setVillainIdx(idx)}
                    className="text-[9px] text-slate-400 hover:text-rose-300 cursor-pointer"
                  >
                    Set as Villain
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Position & Live Bubble Factor Metrics */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/8">
          {mode === 'shove' && (
            <div className="flex items-center gap-1">
              {POSITIONS.slice(0, 5).map((pos) => (
                <button
                  key={pos}
                  type="button"
                  onClick={() => setPosition(pos)}
                  className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                    position === pos
                      ? 'bg-[#f5c430] text-[#13161c]'
                      : 'bg-[#13161c] text-slate-300 hover:text-white'
                  }`}
                >
                  {pos}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-xs font-bold tabular-nums">
            <span className="px-2.5 py-1 rounded-lg bg-[#13161c] border border-white/10 text-amber-300">
              Eff: {effStackBB}bb
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-[#13161c] border border-white/10 text-rose-300">
              Bubble Factor: {bfRes.bubbleFactor.toFixed(2)}x
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-[#13161c] border border-white/10 text-sky-300">
              Risk Prem: +{bfRes.riskPremiumPct.toFixed(1)}%
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-emerald-300">
              {mode === 'shove' ? 'Shove' : 'Call'}: {solution.actionPct}%
            </span>
          </div>
        </div>
      </div>

      {/* Main Grid: 13x13 ICM Matrix + Right Details & Live Quiz */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_0.95fr] gap-3 items-start">
        <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-2.5 space-y-2">
          <div className="grid grid-cols-13 gap-[2px] select-none">
            {Array.from({ length: 13 }, (_, r) =>
              Array.from({ length: 13 }, (__, c) => {
                const hc = matrixCellLabel(r, c);
                const cellData = solution.matrix[hc];
                const f = cellData?.actionFreq ?? 0;
                const active = hc === selectedHand;
                return (
                  <button
                    key={hc}
                    type="button"
                    onClick={() => setSelectedHand(hc)}
                    className={`relative aspect-square rounded-[3px] overflow-hidden flex items-center justify-center cursor-pointer ${
                      active ? 'ring-2 ring-white z-10 scale-105' : ''
                    }`}
                  >
                    <div
                      className="absolute inset-0"
                      style={{
                        background:
                          f >= 0.85
                            ? mode === 'shove'
                              ? '#f43f5e'
                              : '#10b981'
                            : f >= 0.2
                              ? '#f59e0b'
                              : '#1e2430',
                      }}
                    />
                    <span className="relative z-10 text-[8px] sm:text-[9px] font-black text-white drop-shadow">
                      {hc}
                    </span>
                  </button>
                );
              }),
            )}
          </div>
          <p className="text-[11px] text-slate-300">{solution.summary}</p>
        </div>

        <div className="space-y-3">
          {/* Selected Hand Detail */}
          {cell && (
            <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-base font-black text-white">{cell.handClass}</span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-black ${
                    cell.actionFreq >= 0.5
                      ? mode === 'shove'
                        ? 'bg-rose-500/25 text-rose-200'
                        : 'bg-emerald-500/25 text-emerald-200'
                      : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {cell.actionFreq >= 0.5
                    ? `${mode === 'shove' ? 'SHOVE' : 'CALL'} (${Math.round(cell.actionFreq * 100)}%)`
                    : 'FOLD'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl bg-[#13161c] p-2">
                  <div className="text-[10px] text-slate-400">ICM-Adjusted EV</div>
                  <div
                    className={`text-sm font-black tabular-nums ${
                      cell.evBB >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {cell.evBB >= 0 ? '+' : ''}
                    {cell.evBB.toFixed(2)} bb
                  </div>
                </div>
                <div className="rounded-xl bg-[#13161c] p-2">
                  <div className="text-[10px] text-slate-400">Equity vs Range</div>
                  <div className="text-sm font-black text-sky-300 tabular-nums">
                    {cell.equityVsRangePct}%
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Interactive ICM Push/Fold Flash Drill */}
          {quizCell && (
            <div className="rounded-2xl bg-[#1c2029] border border-[#f5c430]/30 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-black text-[#f5c430] flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5" /> ICM Push/Fold Flash Drill
                </span>
                <span className="text-slate-300 font-bold tabular-nums">
                  {quizScore.total > 0
                    ? `${Math.round((quizScore.right / quizScore.total) * 100)}% (${quizScore.right}/${quizScore.total})`
                    : '0/0'}
                </span>
              </div>
              <div className="rounded-xl bg-[#13161c] p-3 text-center">
                <div className="text-[11px] text-slate-400">
                  {effStackBB}bb · {mode === 'shove' ? `${position} Open-Shove` : 'BB vs Shove'} · BF{' '}
                  {bfRes.bubbleFactor.toFixed(2)}x
                </div>
                <div className="text-2xl font-black text-white mt-1">{quizHand}</div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={quizPick !== null}
                  onClick={() => handleQuizAnswer('action')}
                  className="py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/45 text-rose-200 font-black text-xs cursor-pointer disabled:opacity-60"
                >
                  {mode === 'shove' ? 'SHOVE ALL-IN' : 'CALL ALL-IN'}
                </button>
                <button
                  type="button"
                  disabled={quizPick !== null}
                  onClick={() => handleQuizAnswer('fold')}
                  className="py-2 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 font-black text-xs cursor-pointer disabled:opacity-60"
                >
                  FOLD
                </button>
              </div>
              {quizPick && (
                <div className="flex items-center justify-between gap-2 text-xs pt-1">
                  <span className="flex items-center gap-1 font-bold text-white">
                    {(quizPick === 'action') === (quizCell.actionFreq >= 0.5) ? (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" /> Correct! (
                        {quizCell.evBB >= 0 ? '+' : ''}
                        {quizCell.evBB.toFixed(2)} bb)
                      </>
                    ) : (
                      <>
                        <XCircle className="w-4 h-4 text-rose-400" /> Optimal:{' '}
                        {quizCell.actionFreq >= 0.5
                          ? mode === 'shove'
                            ? 'SHOVE'
                            : 'CALL'
                          : 'FOLD'}{' '}
                        ({quizCell.evBB >= 0 ? '+' : ''}
                        {quizCell.evBB.toFixed(2)} bb)
                      </>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={nextQuiz}
                    className="px-2.5 py-1 rounded-lg bg-[#f5c430] text-[#13161c] font-black flex items-center gap-0.5 cursor-pointer"
                  >
                    Next <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
