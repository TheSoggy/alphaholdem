import React from 'react';
import { BarChart3, RotateCcw, X } from 'lucide-react';
import type { SessionStats } from '../engine/types';

interface StatsModalProps {
  stats: SessionStats;
  onReset: () => void;
  onClose: () => void;
}

function pct(num: number, den: number): string {
  if (den <= 0) return '—';
  return `${Math.round((num / den) * 100)}%`;
}

export const StatsModal: React.FC<StatsModalProps> = ({ stats, onReset, onClose }) => {
  const bb100 = stats.hands > 0 ? (stats.netBB / stats.hands) * 100 : 0;
  const pts = stats.bbHistory.length >= 2 ? stats.bbHistory : [0, 0];
  const minVal = Math.min(0, ...pts);
  const maxVal = Math.max(1, ...pts);
  const span = Math.max(1, maxVal - minVal);

  const width = 340;
  const height = 96;
  const polyPoints = pts
    .map((v, i) => {
      const x = (i / Math.max(1, pts.length - 1)) * width;
      const y = height - 8 - ((v - minVal) / span) * (height - 16);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const zeroY = height - 8 - ((0 - minVal) / span) * (height - 16);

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

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md bg-[#1c2029] border border-white/12 rounded-t-3xl sm:rounded-2xl overflow-hidden animate-sheet-up">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#f5c430]" />
            <h2 className="text-base font-bold text-white">Session HUD Stats</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Cumulative BB Graph */}
          <div className="rounded-xl bg-[#13161c] border border-white/8 p-3">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-400 mb-1.5">
              <span>Bankroll Graph (BB)</span>
              <span className="tabular-nums text-white">
                {stats.netBB >= 0 ? '+' : ''}
                {stats.netBB.toFixed(1)} bb
              </span>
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

          {/* 3x3 Metric Grid */}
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

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onReset}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-semibold text-slate-300 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset Session Stats
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
