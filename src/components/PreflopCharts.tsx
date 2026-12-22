import React, { useMemo, useState } from 'react';
import { matrixCellLabel } from '../engine/cards';
import {
  getSpotMatrix,
  getSpotSummaryFreqs,
  PREFLOP_SPOTS,
} from '../engine/ranges';
import type { PreflopSpotId, StackDepthBB } from '../engine/ranges';

const SPOT_IDS: PreflopSpotId[] = [
  'btn_open',
  'bb_vs_open',
  'btn_vs_3bet',
  'bb_vs_limp',
  'bb_vs_4bet',
];

const DEPTHS: StackDepthBB[] = [100, 50, 25];

export const PreflopCharts: React.FC = () => {
  const [spotId, setSpotId] = useState<PreflopSpotId>('btn_open');
  const [depth, setDepth] = useState<StackDepthBB>(100);
  const [selectedHand, setSelectedHand] = useState<string>('A5s');

  const meta = PREFLOP_SPOTS[spotId];
  const matrix = useMemo(() => getSpotMatrix(spotId, depth), [spotId, depth]);
  const summary = useMemo(() => getSpotSummaryFreqs(spotId, depth), [spotId, depth]);
  const selectedStrat = matrix[selectedHand];
  const combosCount =
    selectedHand.length === 2 ? 6 : selectedHand.endsWith('s') ? 4 : 12;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-2 sm:px-4 py-3">
      <div className="max-w-5xl mx-auto space-y-3 pb-6">
        {/* Controls Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10 overflow-x-auto max-w-full">
            {SPOT_IDS.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setSpotId(id)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer ${
                  spotId === id
                    ? 'bg-[#f5c430] text-[#13161c]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {PREFLOP_SPOTS[id].shortTitle}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10">
            {DEPTHS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDepth(d)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                  depth === d
                    ? 'bg-sky-400 text-[#13161c]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {d}bb
              </button>
            ))}
          </div>
        </div>

        {/* Main Grid + Inspector */}
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_290px] gap-3 items-start">
          {/* 13x13 Matrix */}
          <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-2 sm:p-3">
            {/* Legend & Aggregate Bar */}
            <div className="flex items-center justify-between flex-wrap gap-2 mb-2 text-[11px] font-bold">
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1.5 text-rose-300">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
                  {meta.raiseLabel} {summary.raisePct}%
                </span>
                <span className="flex items-center gap-1.5 text-emerald-300">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
                  {meta.callLabel} {summary.callPct}%
                </span>
                {summary.foldPct > 0 && (
                  <span className="flex items-center gap-1.5 text-slate-400">
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-700" />
                    {meta.foldLabel} {summary.foldPct}%
                  </span>
                )}
              </div>
              <span className="text-slate-400 text-[10px]">Tap any hand to inspect</span>
            </div>

            <div className="grid grid-cols-13 gap-[2px] sm:gap-1 select-none">
              {Array.from({ length: 13 }).map((_, r) =>
                Array.from({ length: 13 }).map((__, c) => {
                  const label = matrixCellLabel(r, c);
                  const strat = matrix[label];
                  const rPct = Math.round(strat.raise * 100);
                  const cPct = Math.round(strat.call * 100);
                  const isSel = selectedHand === label;

                  // Multi-stop horizontal linear gradient showing exact GTO mixed frequency
                  const bg = `linear-gradient(90deg, #e11d48 0% ${rPct}%, #10b981 ${rPct}% ${rPct + cPct}%, #272d3a ${rPct + cPct}% 100%)`;

                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setSelectedHand(label)}
                      onMouseEnter={() => setSelectedHand(label)}
                      style={{ background: bg }}
                      className={`aspect-square rounded-[4px] sm:rounded-md flex items-center justify-center text-[9px] min-[400px]:text-[10px] sm:text-xs font-extrabold tracking-tighter cursor-pointer transition-transform ${
                        isSel
                          ? 'ring-2 ring-[#f5c430] scale-105 z-10 text-white shadow-lg'
                          : 'text-white/95 hover:brightness-110'
                      }`}
                    >
                      {label}
                    </button>
                  );
                }),
              )}
            </div>
          </div>

          {/* Right Inspector Card */}
          <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-4 space-y-3">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#f5c430]">
                {meta.heroPos} · {depth}bb
              </div>
              <h3 className="text-base font-bold text-white mt-0.5">{meta.title}</h3>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">{meta.description}</p>
            </div>

            {selectedStrat && (
              <div className="rounded-xl bg-[#13161c] border border-white/10 p-3 space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <span className="text-2xl font-black text-white">{selectedHand}</span>
                  <span className="text-xs font-semibold text-slate-400">
                    {combosCount} combos
                  </span>
                </div>

                {/* Frequency bars */}
                <div className="space-y-1.5">
                  <div>
                    <div className="flex justify-between text-xs font-bold mb-0.5">
                      <span className="text-rose-300">{meta.raiseLabel}</span>
                      <span className="text-white tabular-nums">
                        {Math.round(selectedStrat.raise * 100)}%
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-rose-500"
                        style={{ width: `${selectedStrat.raise * 100}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between text-xs font-bold mb-0.5">
                      <span className="text-emerald-300">{meta.callLabel}</span>
                      <span className="text-white tabular-nums">
                        {Math.round(selectedStrat.call * 100)}%
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500"
                        style={{ width: `${selectedStrat.call * 100}%` }}
                      />
                    </div>
                  </div>

                  {spotId !== 'bb_vs_limp' && (
                    <div>
                      <div className="flex justify-between text-xs font-bold mb-0.5">
                        <span className="text-slate-400">{meta.foldLabel}</span>
                        <span className="text-slate-300 tabular-nums">
                          {Math.round(selectedStrat.fold * 100)}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-slate-600"
                          style={{ width: `${selectedStrat.fold * 100}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <p className="text-xs text-slate-300 pt-1 border-t border-white/8 leading-relaxed">
                  {selectedStrat.note}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
