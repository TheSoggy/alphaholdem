import React, { useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, RotateCcw, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { generateLeakReport, posteriorRate } from '../engine/exploiter';
import type { OpponentProfile } from '../engine/exploiter';
import type { SessionStats } from '../engine/types';

interface StatsModalProps {
  stats: SessionStats;
  heroProfile: OpponentProfile;
  initialTab?: 'hud' | 'leaks';
  onResetStats: () => void;
  onResetProfile: () => void;
  onClose: () => void;
}

function pct(num: number, den: number): string {
  if (den <= 0) return '—';
  return `${Math.round((num / den) * 100)}%`;
}

export const StatsModal: React.FC<StatsModalProps> = ({
  stats,
  heroProfile,
  initialTab = 'hud',
  onResetStats,
  onResetProfile,
  onClose,
}) => {
  const [tab, setTab] = useState<'hud' | 'leaks'>(initialTab);
  const leaks = useMemo(() => generateLeakReport(heroProfile), [heroProfile]);

  const bb100 = stats.hands > 0 ? (stats.netBB / stats.hands) * 100 : 0;
  const pts = stats.bbHistory.length >= 2 ? stats.bbHistory : [0, 0];
  const evPts =
    stats.evHistory && stats.evHistory.length >= 2 ? stats.evHistory : pts;
  const minVal = Math.min(0, ...pts, ...evPts);
  const maxVal = Math.max(1, ...pts, ...evPts);
  const span = Math.max(1, maxVal - minVal);

  const width = 340;
  const height = 104;
  const toPoly = (arr: number[]) =>
    arr
      .map((v, i) => {
        const x = (i / Math.max(1, arr.length - 1)) * width;
        const y = height - 8 - ((v - minVal) / span) * (height - 16);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  const polyPoints = toPoly(pts);
  const evPolyPoints = toPoly(evPts);
  const zeroY = height - 8 - ((0 - minVal) / span) * (height - 16);
  const evAdj = stats.evAdjustedBB ?? stats.netBB;
  const runLuck = Math.round((stats.netBB - evAdj) * 10) / 10;

  const breakdownRows = [
    { label: 'BTN (In Position)', hands: stats.btnHands ?? 0, net: stats.btnNetBB ?? 0 },
    { label: 'BB (Out of Position)', hands: stats.bbHands ?? 0, net: stats.bbNetBB ?? 0 },
    { label: 'Single-Raised Pots', hands: stats.srpHands ?? 0, net: stats.srpNetBB ?? 0 },
    { label: '3-Bet+ Pots', hands: stats.threeBetPotHands ?? 0, net: stats.threeBetPotNetBB ?? 0 },
  ];

  const cards = [
    { label: 'Hands', value: String(stats.hands), color: 'text-white' },
    {
      label: 'Net BB',
      value: `${stats.netBB >= 0 ? '+' : ''}${stats.netBB.toFixed(1)}`,
      color: stats.netBB >= 0 ? 'text-emerald-400' : 'text-rose-400',
    },
    {
      label: 'BB / 100',
      value: stats.hands > 0 ? `${bb100 >= 0 ? '+' : ''}${bb100.toFixed(1)}` : '—',
      color: bb100 >= 0 ? 'text-emerald-400' : 'text-rose-400',
    },
    { label: 'VPIP', value: pct(stats.vpipHands, stats.hands), color: 'text-sky-300' },
    { label: 'PFR', value: pct(stats.pfrHands, stats.hands), color: 'text-amber-300' },
    { label: '3-Bet', value: pct(stats.threeBetHands, stats.threeBetOpps), color: 'text-rose-300' },
    { label: 'C-Bet', value: pct(stats.cbetHands, stats.cbetOpps), color: 'text-white' },
    { label: 'WTSD', value: pct(stats.wentToShowdown, stats.hands), color: 'text-slate-200' },
    {
      label: 'W$SD',
      value: pct(stats.wonAtShowdown, stats.wentToShowdown),
      color: 'text-emerald-300',
    },
  ];

  const trackedRows = [
    { label: 'Fold BB vs Open', stat: heroProfile.foldToOpen },
    { label: 'Fold to 3-Bet', stat: heroProfile.foldTo3Bet },
    { label: 'Fold to Flop C-Bet', stat: heroProfile.foldToFlopCBet },
    { label: 'Fold to Turn Barrel', stat: heroProfile.foldToTurnBarrel },
    { label: 'Fold to River Bet', stat: heroProfile.foldToRiverBet },
    { label: 'River Bet / Bluff Freq', stat: heroProfile.riverAggression },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-lg max-h-[90dvh] bg-[#1c2029] border border-white/12 rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden animate-sheet-up">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#f5c430]" />
            <h2 className="text-base font-bold text-white">HUD & Adaptive Leak Report</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Toggle */}
        <div className="px-4 pt-3 shrink-0">
          <div className="flex bg-[#13161c] p-1 rounded-xl border border-white/10">
            <button
              type="button"
              onClick={() => setTab('hud')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                tab === 'hud' ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300 hover:text-white'
              }`}
            >
              Session HUD
            </button>
            <button
              type="button"
              onClick={() => setTab('leaks')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                tab === 'leaks' ? 'bg-[#f5c430] text-[#13161c]' : 'text-slate-300 hover:text-white'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              Leak Report
              {leaks.length > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${
                    tab === 'leaks' ? 'bg-black/20 text-[#13161c]' : 'bg-rose-500/25 text-rose-300'
                  }`}
                >
                  {leaks.length}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'hud' ? (
            <>
              <div className="rounded-xl bg-[#13161c] border border-white/8 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-400">
                  <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1 text-emerald-300">
                      <span className="w-2.5 h-0.5 bg-emerald-400 inline-block rounded" />
                      Actual: {stats.netBB >= 0 ? '+' : ''}
                      {stats.netBB.toFixed(1)}bb
                    </span>
                    <span className="flex items-center gap-1 text-amber-300">
                      <span className="w-2.5 h-0.5 bg-amber-400 inline-block rounded" />
                      All-In EV: {evAdj >= 0 ? '+' : ''}
                      {evAdj.toFixed(1)}bb
                    </span>
                  </div>
                  {Math.abs(runLuck) >= 0.5 && (
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] tabular-nums ${
                        runLuck >= 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {runLuck >= 0 ? `+${runLuck}bb above EV` : `${runLuck}bb below EV`}
                    </span>
                  )}
                </div>
                <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-24 overflow-visible">
                  <line
                    x1={0}
                    y1={zeroY}
                    x2={width}
                    y2={zeroY}
                    stroke="rgba(255,255,255,0.16)"
                    strokeDasharray="4 4"
                  />
                  {/* All-In Adjusted EV Yellow Line */}
                  <polyline
                    fill="none"
                    stroke="#f5c430"
                    strokeWidth="2"
                    strokeDasharray="5 3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={evPolyPoints}
                  />
                  {/* Actual Net BB Green/Rose Line */}
                  <polyline
                    fill="none"
                    stroke={stats.netBB >= 0 ? '#34d399' : '#fb7185'}
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={polyPoints}
                  />
                </svg>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {cards.map((c) => (
                  <div
                    key={c.label}
                    className="rounded-xl bg-[#13161c] border border-white/8 p-2.5 text-center"
                  >
                    <div className="text-[10px] font-bold uppercase text-slate-400">{c.label}</div>
                    <div className={`text-base font-black tabular-nums mt-0.5 ${c.color}`}>
                      {c.value}
                    </div>
                  </div>
                ))}
              </div>

              {/* GTO Score & EV Loss by Street */}
              {(stats.gtoDecisions ?? 0) > 0 && (
                <div className="rounded-xl bg-[#13161c] border border-sky-400/25 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
                      Live GTO Score ({stats.gtoDecisions} graded decisions)
                    </span>
                    <span className="text-sm font-black text-emerald-400 tabular-nums">
                      {Math.round(((stats.gtoOptimal ?? 0) / Math.max(1, stats.gtoDecisions ?? 1)) * 100)} / 100
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 text-center">
                    {(['preflop', 'flop', 'turn', 'river'] as const).map((st) => {
                      const loss = stats.evLossByStreet?.[st] ?? 0;
                      return (
                        <div key={st} className="rounded-lg bg-white/5 p-1.5">
                          <div className="text-[9px] uppercase font-bold text-slate-400">{st}</div>
                          <div
                            className={`text-xs font-black tabular-nums mt-0.5 ${
                              loss > 2 ? 'text-rose-400' : loss > 0.5 ? 'text-amber-300' : 'text-emerald-300'
                            }`}
                          >
                            -{loss.toFixed(1)}bb
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Positional & Pot-Type P&L Breakdown */}
              <div className="rounded-xl bg-[#13161c] border border-white/8 p-3 space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Positional & Pot-Type Breakdown
                </div>
                <div className="divide-y divide-white/6">
                  {breakdownRows.map((row) => {
                    const rate = row.hands > 0 ? (row.net / row.hands) * 100 : 0;
                    return (
                      <div
                        key={row.label}
                        className="py-1.5 flex items-center justify-between text-xs tabular-nums"
                      >
                        <span className="font-semibold text-slate-200">{row.label}</span>
                        <div className="flex items-center gap-3">
                          <span className="text-slate-400 text-[11px]">{row.hands}h</span>
                          <span
                            className={`font-black w-16 text-right ${
                              row.net > 0
                                ? 'text-emerald-400'
                                : row.net < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-300'
                            }`}
                          >
                            {row.net >= 0 ? '+' : ''}
                            {row.net.toFixed(1)}bb
                          </span>
                          <span className="text-[11px] text-slate-400 w-20 text-right">
                            {row.hands > 0 ? `${rate >= 0 ? '+' : ''}${rate.toFixed(0)} bb/100` : '—'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onResetStats}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-semibold text-slate-300 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reset Session Stats
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-xl bg-[#13161c] border border-white/10 p-3 flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-white">
                    Adaptive Shark Player Model ({heroProfile.handsObserved} hands)
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Tracks your real tendencies with Bayesian shrinkage toward GTO priors and exploits deviations.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onResetProfile}
                  className="shrink-0 px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-[11px] font-bold text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Reset
                </button>
              </div>

              {leaks.length === 0 ? (
                <div className="rounded-2xl bg-emerald-500/10 border border-emerald-400/25 p-4 text-center space-y-1">
                  <ShieldCheck className="w-6 h-6 text-emerald-400 mx-auto" />
                  <div className="text-sm font-bold text-emerald-200">
                    {heroProfile.handsObserved < 10
                      ? 'Gathering sample size...'
                      : 'No major leaks detected yet!'}
                  </div>
                  <p className="text-xs text-slate-300">
                    {heroProfile.handsObserved < 10
                      ? 'Play 10+ hands vs AI so Adaptive Shark can build a statistically confident Bayesian profile of your game.'
                      : 'Your tracked frequencies are staying close to HUNL GTO equilibrium.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {leaks.map((lk) => (
                    <div
                      key={lk.id}
                      className="rounded-2xl bg-[#13161c] border border-white/10 p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <AlertTriangle
                            className={`w-3.5 h-3.5 shrink-0 ${
                              lk.severity === 'Major'
                                ? 'text-rose-400'
                                : lk.severity === 'Moderate'
                                  ? 'text-amber-300'
                                  : 'text-sky-300'
                            }`}
                          />
                          <span className="text-xs font-bold text-white">{lk.title}</span>
                        </div>
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                            lk.severity === 'Major'
                              ? 'bg-rose-500/20 text-rose-300'
                              : lk.severity === 'Moderate'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-sky-500/20 text-sky-300'
                          }`}
                        >
                          {lk.severity}
                        </span>
                      </div>
                      <div className="flex items-center flex-wrap gap-x-3 gap-y-0.5 text-[11px] tabular-nums text-slate-300">
                        <span className="text-slate-400 font-semibold">{lk.metricLabel}:</span>
                        <span>
                          You <strong className="text-white">{lk.observedPct}%</strong>
                        </span>
                        <span>
                          GTO <strong className="text-emerald-300">{lk.gtoPct}%</strong>
                        </span>
                        <span className="text-slate-400">
                          ({lk.trials} spots · {lk.confidencePct}% conf)
                        </span>
                      </div>
                      <p className="text-[11px] text-amber-200/90 leading-snug">
                        <strong>AI Exploit:</strong> {lk.aiCounter}
                      </p>
                      <p className="text-[11px] text-slate-300 leading-snug">
                        <strong>Fix:</strong> {lk.howToFix}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {/* Posterior Radar Table */}
              <div className="rounded-xl bg-[#13161c] border border-white/8 p-3 space-y-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Live Bayesian Frequencies (Posterior vs GTO)
                </div>
                {trackedRows.map((row) => {
                  const postPct = Math.round(posteriorRate(row.stat) * 100);
                  const gtoPct = Math.round(row.stat.gtoPrior * 100);
                  return (
                    <div key={row.label} className="space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">{row.label}</span>
                        <span className="tabular-nums text-slate-200 font-semibold">
                          {postPct}%{' '}
                          <span className="text-slate-500">
                            (GTO {gtoPct}% · n={row.stat.trials})
                          </span>
                        </span>
                      </div>
                      <div className="relative h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-sky-400/80 rounded-full"
                          style={{ width: `${postPct}%` }}
                        />
                        <div
                          className="absolute top-0 bottom-0 w-0.5 bg-[#f5c430]"
                          style={{ left: `${gtoPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
