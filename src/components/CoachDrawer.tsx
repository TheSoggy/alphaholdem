import React from 'react';
import { Brain, CheckCircle2, Loader2, Sparkles, X } from 'lucide-react';
import type { CoachAnalysis } from '../engine/coach';
import type { PlayerAction } from '../engine/types';

interface CoachDrawerProps {
  analysis: CoachAnalysis | null;
  loading: boolean;
  onApplyAction?: (action: PlayerAction) => void;
  onClose: () => void;
}

export const CoachDrawer: React.FC<CoachDrawerProps> = ({
  analysis,
  loading,
  onApplyAction,
  onClose,
}) => {
  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center sm:justify-end">
      <div className="w-full sm:w-[400px] sm:h-full max-h-[85dvh] sm:max-h-full bg-[#181c24] border-t sm:border-t-0 sm:border-l border-white/12 rounded-t-3xl sm:rounded-none flex flex-col overflow-hidden animate-sheet-up">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2">
            <Brain className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-bold text-white">GTO Live Coach</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
              <span className="text-xs font-medium">Simulating equity vs opponent range...</span>
            </div>
          ) : !analysis ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Waiting for your turn to analyze the spot.
            </div>
          ) : (
            <>
              {/* Summary Callout */}
              <div className="rounded-2xl bg-sky-500/10 border border-sky-400/30 p-3">
                <div className="flex items-center gap-1.5 text-xs font-bold text-sky-300 mb-1">
                  <Sparkles className="w-3.5 h-3.5" />
                  Recommended: {analysis.recommended.label}
                </div>
                <p className="text-xs text-slate-200 leading-relaxed">{analysis.summary}</p>
              </div>

              {/* Key Metrics */}
              <div className="grid grid-cols-4 gap-1.5">
                <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                  <div className="text-[10px] text-slate-400 font-semibold">Equity</div>
                  <div className="text-sm font-black text-emerald-400 tabular-nums">
                    {analysis.equityPct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                  <div className="text-[10px] text-slate-400 font-semibold">Pot Odds</div>
                  <div className="text-sm font-black text-amber-300 tabular-nums">
                    {analysis.potOddsPct > 0 ? `${analysis.potOddsPct.toFixed(0)}%` : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                  <div className="text-[10px] text-slate-400 font-semibold">MDF</div>
                  <div className="text-sm font-black text-sky-300 tabular-nums">
                    {analysis.potOddsPct > 0 ? `${analysis.mdfPct}%` : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                  <div className="text-[10px] text-slate-400 font-semibold">SPR</div>
                  <div className="text-sm font-black text-white tabular-nums">{analysis.spr}</div>
                </div>
              </div>

              {/* Hand & Texture Tags */}
              <div className="flex flex-wrap gap-1.5">
                <span className="px-2 py-0.5 rounded-full bg-white/10 text-[11px] font-bold text-white">
                  {analysis.handClass} · {analysis.handLabel}
                </span>
                {analysis.drawLabel && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[11px] font-semibold text-emerald-300">
                    {analysis.drawLabel}
                  </span>
                )}
                {analysis.boardTags.map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 rounded-full bg-white/6 text-[11px] text-slate-300"
                  >
                    {tag}
                  </span>
                ))}
              </div>

              {/* Candidate Actions & EV Table */}
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Action EV & GTO Mix
                </div>
                {analysis.candidates.map((c) => {
                  const freqPct = Math.round(c.freq * 100);
                  const evSign = c.evBB > 0 ? '+' : '';
                  return (
                    <div
                      key={c.id}
                      className={`rounded-xl p-2.5 border ${
                        c.isBest
                          ? 'bg-[#f5c430]/10 border-[#f5c430]/45'
                          : 'bg-[#13161c] border-white/8'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5">
                          {c.isBest && <CheckCircle2 className="w-3.5 h-3.5 text-[#f5c430]" />}
                          <span className="text-xs font-bold text-white">{c.label}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-black tabular-nums ${
                              c.evBB >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {evSign}
                            {c.evBB.toFixed(2)} bb
                          </span>
                          <span className="text-[11px] font-bold text-slate-300 tabular-nums w-9 text-right">
                            {freqPct}%
                          </span>
                        </div>
                      </div>

                      <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            c.isBest ? 'bg-[#f5c430]' : 'bg-sky-400/70'
                          }`}
                          style={{ width: `${Math.max(2, freqPct)}%` }}
                        />
                      </div>

                      {onApplyAction && c.isBest && (
                        <button
                          type="button"
                          onClick={() => {
                            onApplyAction(c.action);
                            onClose();
                          }}
                          className="mt-2 w-full py-1.5 rounded-lg bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] text-xs font-black cursor-pointer"
                        >
                          Play {c.label}
                        </button>
                      )}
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
