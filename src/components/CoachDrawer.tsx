import React from 'react';
import { Brain, CheckCircle2, Cpu, Loader2, Sparkles, X, Zap } from 'lucide-react';
import type { CoachAnalysis, CoachMode } from '../engine/coach';
import type { PlayerAction } from '../engine/types';

interface CoachDrawerProps {
  analysis: CoachAnalysis | null;
  loading: boolean;
  coachMode: CoachMode;
  opponentLabel?: string;
  onChangeMode: (mode: CoachMode) => void;
  onApplyAction?: (action: PlayerAction) => void;
  onClose: () => void;
}

export const CoachDrawer: React.FC<CoachDrawerProps> = ({
  analysis,
  loading,
  coachMode,
  opponentLabel,
  onChangeMode,
  onApplyAction,
  onClose,
}) => {
  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center sm:justify-end">
      <div className="w-full sm:w-[410px] sm:h-full max-h-[86dvh] sm:max-h-full bg-[#181c24] border-t sm:border-t-0 sm:border-l border-white/12 rounded-t-3xl sm:rounded-none flex flex-col overflow-hidden animate-sheet-up">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2">
            <Brain className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-bold text-white">Live Coach</h2>
            {analysis?.engineSource === 'neural' && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-400/30 text-[10px] font-bold text-sky-300">
                <Cpu className="w-2.5 h-2.5" />
                Deep-CFR {analysis.modelTag}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* GTO vs Exploitative Mode Switcher */}
        <div className="px-4 pt-3">
          <div className="flex bg-[#13161c] p-1 rounded-xl border border-white/10">
            <button
              type="button"
              onClick={() => onChangeMode('gto')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1 cursor-pointer ${
                coachMode === 'gto'
                  ? 'bg-sky-400 text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Pure GTO
            </button>
            <button
              type="button"
              onClick={() => onChangeMode('exploitative')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1 cursor-pointer ${
                coachMode === 'exploitative'
                  ? 'bg-[#f5c430] text-[#13161c]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Zap className="w-3.5 h-3.5" />
              Exploit {opponentLabel ? `(${opponentLabel})` : ''}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
              <span className="text-xs font-medium">
                Evaluating Deep-CFR policy & range equity...
              </span>
            </div>
          ) : !analysis ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Waiting for your turn to analyze the spot.
            </div>
          ) : (
            <>
              {/* Summary Callout */}
              <div
                className={`rounded-2xl p-3 border ${
                  coachMode === 'exploitative'
                    ? 'bg-[#f5c430]/10 border-[#f5c430]/35'
                    : 'bg-sky-500/10 border-sky-400/30'
                }`}
              >
                <div
                  className={`flex items-center gap-1.5 text-xs font-bold mb-1 ${
                    coachMode === 'exploitative' ? 'text-[#f5c430]' : 'text-sky-300'
                  }`}
                >
                  {coachMode === 'exploitative' ? (
                    <Zap className="w-3.5 h-3.5" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  Recommended: {analysis.recommended.label}
                </div>
                <p className="text-xs text-slate-200 leading-relaxed">{analysis.summary}</p>
              </div>

              {/* Exploit Notes (if Exploitative mode found active deviations) */}
              {coachMode === 'exploitative' && analysis.exploitNotes.length > 0 && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-400/25 p-2.5 space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    Active Exploitative Adjustments
                  </div>
                  {analysis.exploitNotes.map((n, i) => (
                    <div key={i} className="text-xs text-amber-100 leading-snug">
                      • {n}
                    </div>
                  ))}
                </div>
              )}

              {/* Key Metrics */}
              <div className="grid grid-cols-4 gap-1.5">
                <div className="rounded-xl bg-[#13161c] border border-white/8 p-2 text-center">
                  <div className="text-[10px] text-slate-400 font-semibold">Equity</div>
                  <div className="text-sm font-black text-emerald-400 tabular-nums">
                    {analysis.equityPct.toFixed(1)}%
                  </div>
                  <div className="text-[9px] text-slate-500 tabular-nums">
                    {analysis.equityExact
                      ? `Exact · ${analysis.equitySamples.toLocaleString()}`
                      : `${(analysis.equitySamples / 1000).toFixed(0)}k hands`}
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
                  {coachMode === 'exploitative'
                    ? 'Exploitative EV & Mix (vs GTO)'
                    : 'Action EV & GTO Mix'}
                </div>
                {analysis.candidates.map((c) => {
                  const freqPct = Math.round(c.freq * 100);
                  const gtoPct = c.gtoFreq !== undefined ? Math.round(c.gtoFreq * 100) : null;
                  const delta =
                    coachMode === 'exploitative' && gtoPct !== null ? freqPct - gtoPct : null;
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
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`text-xs font-black tabular-nums ${
                              c.evBB >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {evSign}
                            {c.evBB.toFixed(2)} bb
                          </span>
                          <span className="text-[11px] font-bold text-slate-200 tabular-nums w-8 text-right">
                            {freqPct}%
                          </span>
                          {delta !== null && Math.abs(delta) >= 2 && (
                            <span
                              className={`text-[10px] font-bold px-1 rounded ${
                                delta > 0
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-rose-500/20 text-rose-300'
                              }`}
                            >
                              {delta > 0 ? `+${delta}` : delta}%
                            </span>
                          )}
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
