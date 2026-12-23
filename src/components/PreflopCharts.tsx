import React, { useEffect, useMemo, useState } from 'react';
import { Trophy, Users } from 'lucide-react';
import { matrixCellLabel } from '../engine/cards';
import {
  getAvailableScenarios,
  getMultiSeatRange,
  getPositionsForSeats,
  getTableSizeLabel,
  getValidOpeners,
} from '../engine/ranges';
import type {
  MultiScenarioId,
  StackDepthBB,
  TablePosition,
  TableSeatCount,
} from '../engine/ranges';
import { IcmPanel } from './IcmPanel';

const DEPTHS: StackDepthBB[] = [100, 50, 25];

const SCENARIO_LABELS: Record<MultiScenarioId, string> = {
  rfi: 'Open (RFI)',
  vs_open: 'vs Open',
  vs_3bet: 'vs 3-Bet',
  vs_limp: 'vs Limp',
  vs_4bet: 'vs 4-Bet',
};

export const PreflopCharts: React.FC = () => {
  const [chartMode, setChartMode] = useState<'cash' | 'icm'>('cash');
  const [seats, setSeats] = useState<TableSeatCount>(2);
  const [heroPos, setHeroPos] = useState<TablePosition>('BTN');
  const [scenario, setScenario] = useState<MultiScenarioId>('rfi');
  const [openerPos, setOpenerPos] = useState<TablePosition | undefined>(undefined);
  const [depth, setDepth] = useState<StackDepthBB>(100);
  const [selectedHand, setSelectedHand] = useState<string>('A5s');

  const positions = useMemo(() => getPositionsForSeats(seats), [seats]);

  // Keep selected heroPos valid when sliding seat count
  useEffect(() => {
    if (!positions.includes(heroPos)) {
      setHeroPos(positions[0]);
    }
  }, [positions, heroPos]);

  const effectiveHeroPos: TablePosition = positions.includes(heroPos) ? heroPos : positions[0];
  const scenarios = useMemo(
    () => getAvailableScenarios(seats, effectiveHeroPos),
    [seats, effectiveHeroPos],
  );
  const effectiveScenario: MultiScenarioId = scenarios.includes(scenario)
    ? scenario
    : scenarios[0];

  const validOpeners = useMemo(
    () => getValidOpeners(seats, effectiveHeroPos),
    [seats, effectiveHeroPos],
  );
  const effectiveOpener: TablePosition | undefined =
    effectiveScenario === 'vs_open'
      ? openerPos && validOpeners.includes(openerPos)
        ? openerPos
        : validOpeners[validOpeners.length - 1]
      : undefined;

  const rangeData = useMemo(
    () =>
      getMultiSeatRange({
        seats,
        heroPos: effectiveHeroPos,
        scenario: effectiveScenario,
        openerPos: effectiveOpener,
        depth,
      }),
    [seats, effectiveHeroPos, effectiveScenario, effectiveOpener, depth],
  );

  const selectedStrat = rangeData.matrix[selectedHand];
  const combosCount =
    selectedHand.length === 2 ? 6 : selectedHand.endsWith('s') ? 4 : 12;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-2 sm:px-4 py-3">
      <div className="max-w-5xl mx-auto space-y-3 pb-20 sm:pb-8">
        {/* Cash Charts vs Tournament ICM Switcher */}
        <div className="flex items-center justify-center">
          <div className="inline-flex items-center gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10">
            <button
              type="button"
              onClick={() => setChartMode('cash')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                chartMode === 'cash'
                  ? 'bg-[#f5c430] text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" /> Cash Ranges (2–9 Seats)
            </button>
            <button
              type="button"
              onClick={() => setChartMode('icm')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                chartMode === 'icm'
                  ? 'bg-[#f5c430] text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Trophy className="w-3.5 h-3.5" /> Tournament ICM & Push/Fold
            </button>
          </div>
        </div>

        {chartMode === 'icm' ? (
          <IcmPanel />
        ) : (
          <>
        {/* Table Size Slider + Dynamic Positions Bar */}
        <div className="rounded-2xl bg-[#1c2029] border border-white/10 p-3 space-y-2.5">
          {/* Top Row: Seats Slider + Stack Depth */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex-1 min-w-[210px] space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-bold text-slate-300">
                  <Users className="w-3.5 h-3.5 text-[#f5c430]" />
                  Table Seats
                </span>
                <span className="px-2 py-0.5 rounded-full bg-[#f5c430]/15 border border-[#f5c430]/40 text-[#f5c430] font-black text-[11px] tabular-nums">
                  {getTableSizeLabel(seats)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold text-slate-400">2</span>
                <input
                  type="range"
                  min={2}
                  max={9}
                  step={1}
                  value={seats}
                  aria-label="Number of table seats"
                  onChange={(e) => setSeats(Number(e.target.value) as TableSeatCount)}
                  className="bet-slider flex-1"
                />
                <span className="text-[10px] font-bold text-slate-400">9</span>
              </div>
            </div>

            <div className="flex items-center gap-1 bg-[#13161c] p-1 rounded-xl border border-white/10">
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

          {/* Dynamic Positions Selector */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/8">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
              Position:
            </span>
            {positions.map((pos) => {
              const active = effectiveHeroPos === pos;
              const label = seats === 2 && pos === 'BTN' ? 'BTN (SB)' : pos;
              return (
                <button
                  key={pos}
                  type="button"
                  onClick={() => setHeroPos(pos)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#f5c430] text-[#13161c] shadow-sm'
                      : 'bg-[#13161c] text-slate-300 border border-white/8 hover:text-white hover:bg-white/8'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Scenario & Opener Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/8">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                Spot:
              </span>
              {scenarios.map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setScenario(sc)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                    effectiveScenario === sc
                      ? 'bg-emerald-400 text-[#13161c]'
                      : 'bg-[#13161c] text-slate-300 border border-white/8 hover:text-white'
                  }`}
                >
                  {SCENARIO_LABELS[sc]}
                </button>
              ))}
            </div>

            {effectiveScenario === 'vs_open' && validOpeners.length > 1 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                  vs Opener:
                </span>
                {validOpeners.map((op) => (
                  <button
                    key={op}
                    type="button"
                    onClick={() => setOpenerPos(op)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                      effectiveOpener === op
                        ? 'bg-rose-500 text-white'
                        : 'bg-[#13161c] text-slate-300 border border-white/8 hover:text-white'
                    }`}
                  >
                    {op}
                  </button>
                ))}
              </div>
            )}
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
                  {rangeData.raiseLabel} {rangeData.summary.raisePct}%
                </span>
                {rangeData.summary.callPct > 0 && (
                  <span className="flex items-center gap-1.5 text-emerald-300">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
                    {rangeData.callLabel} {rangeData.summary.callPct}%
                  </span>
                )}
                {rangeData.summary.foldPct > 0 && (
                  <span className="flex items-center gap-1.5 text-slate-400">
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-700" />
                    {rangeData.foldLabel} {rangeData.summary.foldPct}%
                  </span>
                )}
              </div>
              <span className="text-slate-400 text-[10px]">Tap any hand to inspect</span>
            </div>

            <div className="grid grid-cols-13 gap-[2px] sm:gap-1 select-none">
              {Array.from({ length: 13 }).map((_, r) =>
                Array.from({ length: 13 }).map((__, c) => {
                  const label = matrixCellLabel(r, c);
                  const strat = rangeData.matrix[label];
                  const rPct = Math.round(strat.raise * 100);
                  const cPct = Math.round(strat.call * 100);
                  const isSel = selectedHand === label;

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
                {rangeData.subtitle}
              </div>
              <h3 className="text-base font-bold text-white mt-0.5">{rangeData.title}</h3>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                {rangeData.description}
              </p>
            </div>

            {selectedStrat && (
              <div className="rounded-xl bg-[#13161c] border border-white/10 p-3 space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <span className="text-2xl font-black text-white">{selectedHand}</span>
                  <span className="text-xs font-semibold text-slate-400">
                    {combosCount} combos
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div>
                    <div className="flex justify-between text-xs font-bold mb-0.5">
                      <span className="text-rose-300">{rangeData.raiseLabel}</span>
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

                  {(effectiveScenario !== 'rfi' ||
                    effectiveHeroPos === 'SB' ||
                    seats === 2) && (
                    <div>
                      <div className="flex justify-between text-xs font-bold mb-0.5">
                        <span className="text-emerald-300">{rangeData.callLabel}</span>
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
                  )}

                  {effectiveScenario !== 'vs_limp' && (
                    <div>
                      <div className="flex justify-between text-xs font-bold mb-0.5">
                        <span className="text-slate-400">{rangeData.foldLabel}</span>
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
          </>
        )}
      </div>
    </div>
  );
};
