import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  History,
  Loader2,
  X,
} from 'lucide-react';
import { cardToString } from '../engine/cards';
import type { ActionGrade } from '../engine/coach';
import { formatPotChips, replayHandToAction } from '../engine/game';
import type { SavedHand } from '../engine/types';
import { engineClient } from '../worker/engineClient';
import type { HandAuditItem } from '../worker/engineWorker';
import { PlayingCard } from './PlayingCard';

interface HandReviewModalProps {
  hands: SavedHand[];
  initialHandId?: string | null;
  fourColor: boolean;
  onClose: () => void;
}

const GRADE_STYLE: Record<ActionGrade, string> = {
  Best: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40',
  Good: 'bg-sky-500/20 text-sky-300 border-sky-400/40',
  Inaccuracy: 'bg-amber-500/20 text-amber-300 border-amber-400/40',
  Mistake: 'bg-orange-500/20 text-orange-300 border-orange-400/40',
  Blunder: 'bg-rose-500/20 text-rose-300 border-rose-400/40',
};

function formatHandExport(h: SavedHand): string {
  const lines = [
    `AlphaHoldem Hand #${h.handNumber} (${h.smallBlind}/${h.bigBlind} HUNL)`,
    `Hero (${h.heroSeat === h.buttonSeat ? 'BTN' : 'BB'}): ${h.holeCards[h.heroSeat].map(cardToString).join(' ')}`,
    `${h.opponentName}: ${h.holeCards[h.heroSeat === 0 ? 1 : 0].map(cardToString).join(' ')}`,
    `Board: ${h.board.length ? h.board.map(cardToString).join(' ') : '(none)'}`,
    `Actions:`,
  ];
  for (const a of h.actions) {
    const actor = a.seat === h.heroSeat ? 'Hero' : h.opponentName;
    lines.push(`  [${a.street}] ${actor}: ${a.type} ${a.added > 0 ? formatPotChips(a.streetTotal, h.bigBlind) : ''}`);
  }
  lines.push(`Result: ${h.result.summary}`);
  return lines.join('\n');
}

export const HandReviewModal: React.FC<HandReviewModalProps> = ({
  hands,
  initialHandId,
  fourColor,
  onClose,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(
    initialHandId ?? hands[0]?.id ?? null,
  );
  const [stepIdx, setStepIdx] = useState<number>(0);
  const [audits, setAudits] = useState<HandAuditItem[]>([]);
  const [auditing, setAuditing] = useState(false);
  const [copied, setCopied] = useState(false);

  const selectedHand = useMemo(
    () => hands.find((h) => h.id === selectedId) ?? hands[0] ?? null,
    [hands, selectedId],
  );

  const decisionActions = useMemo(
    () =>
      selectedHand
        ? selectedHand.actions.filter((a) => a.type !== 'post_sb' && a.type !== 'post_bb')
        : [],
    [selectedHand],
  );

  useEffect(() => {
    if (!selectedHand) {
      setAudits([]);
      return;
    }
    setStepIdx(decisionActions.length);
    let cancelled = false;
    setAuditing(true);
    engineClient
      .auditHand(selectedHand)
      .then((res) => {
        if (!cancelled) {
          setAudits(res);
          setAuditing(false);
        }
      })
      .catch(() => {
        if (!cancelled) setAuditing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedHand, decisionActions.length]);

  const replayed = useMemo(() => {
    if (!selectedHand) return null;
    const names: [string, string] =
      selectedHand.heroSeat === 0
        ? ['Hero', selectedHand.opponentName]
        : [selectedHand.opponentName, 'Hero'];
    return replayHandToAction(selectedHand, stepIdx, names);
  }, [selectedHand, stepIdx]);

  const auditMap = useMemo(() => {
    const m = new Map<number, HandAuditItem>();
    for (const item of audits) m.set(item.actionIndex, item);
    return m;
  }, [audits]);

  const activeAudit = stepIdx > 0 ? auditMap.get(stepIdx - 1) : undefined;

  const handleCopy = () => {
    if (!selectedHand) return;
    navigator.clipboard?.writeText(formatHandExport(selectedHand)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-4xl h-[92dvh] sm:h-[85dvh] bg-[#181c24] border border-white/12 rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden animate-sheet-up">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[#f5c430]" />
            <h2 className="text-sm sm:text-base font-bold text-white">
              Hand History & Coach Audit
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {selectedHand && (
              <button
                type="button"
                onClick={handleCopy}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-semibold text-slate-200 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Export'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-slate-300 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {hands.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-400">
            <History className="w-8 h-8 mb-2 opacity-40" />
            <div className="text-sm font-semibold text-slate-200">No completed hands yet</div>
            <p className="text-xs mt-1 max-w-xs">
              Play a hand vs AI or online, then open Review to replay every street with GTO Coach EV grading.
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
            {/* Hand List Sidebar / Horizontal Strip on mobile */}
            <div className="sm:w-64 shrink-0 border-b sm:border-b-0 sm:border-r border-white/10 overflow-x-auto sm:overflow-y-auto flex sm:flex-col gap-1.5 p-2 bg-[#13161c]/70">
              {hands.map((h) => {
                const netBB = h.result.netChips[h.heroSeat] / h.bigBlind;
                const active = h.id === selectedHand?.id;
                const heroHole = h.holeCards[h.heroSeat];
                return (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setSelectedId(h.id)}
                    className={`shrink-0 sm:w-full text-left px-2.5 py-2 rounded-xl border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#f5c430]/14 border-[#f5c430]/60'
                        : 'bg-[#1c2029] border-white/8 hover:bg-white/6'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-300">
                        #{h.handNumber} · {h.heroSeat === h.buttonSeat ? 'BTN' : 'BB'}
                      </span>
                      <span
                        className={`text-xs font-black tabular-nums ${
                          netBB > 0
                            ? 'text-emerald-400'
                            : netBB < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                        }`}
                      >
                        {netBB >= 0 ? '+' : ''}
                        {netBB.toFixed(1)}bb
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <span className="text-xs font-bold text-white tracking-tight">
                        {cardToString(heroHole[0])} {cardToString(heroHole[1])}
                      </span>
                      <span className="text-[10px] text-slate-400 truncate">
                        vs {h.opponentName}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Replayer & Audit Panel */}
            {selectedHand && replayed && (
              <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-4">
                {/* Visual Snapshot */}
                <div className="rounded-2xl bg-[#13161c] border border-white/10 p-3 sm:p-4 space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-300">
                        Hero ({selectedHand.heroSeat === selectedHand.buttonSeat ? 'BTN' : 'BB'})
                      </span>
                      <div className="flex gap-1">
                        <PlayingCard
                          card={selectedHand.holeCards[selectedHand.heroSeat][0]}
                          size="sm"
                          fourColor={fourColor}
                          noAnimate
                        />
                        <PlayingCard
                          card={selectedHand.holeCards[selectedHand.heroSeat][1]}
                          size="sm"
                          fourColor={fourColor}
                          noAnimate
                        />
                      </div>
                    </div>

                    <div className="text-center">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                        {replayed.street} · Pot
                      </div>
                      <div className="text-sm font-black text-[#f5c430] tabular-nums">
                        {formatPotChips(replayed.pot, selectedHand.bigBlind)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex gap-1">
                        <PlayingCard
                          card={selectedHand.holeCards[selectedHand.heroSeat === 0 ? 1 : 0][0]}
                          size="sm"
                          fourColor={fourColor}
                          noAnimate
                        />
                        <PlayingCard
                          card={selectedHand.holeCards[selectedHand.heroSeat === 0 ? 1 : 0][1]}
                          size="sm"
                          fourColor={fourColor}
                          noAnimate
                        />
                      </div>
                      <span className="text-xs font-bold text-slate-300">
                        {selectedHand.opponentName}
                      </span>
                    </div>
                  </div>

                  {/* Board at current step */}
                  <div className="flex items-center justify-center gap-1.5 pt-1">
                    {[0, 1, 2, 3, 4].map((idx) =>
                      replayed.board[idx] !== undefined ? (
                        <PlayingCard
                          key={idx}
                          card={replayed.board[idx]}
                          size="sm"
                          fourColor={fourColor}
                          noAnimate
                        />
                      ) : (
                        <PlayingCard key={idx} emptySlot size="sm" />
                      ),
                    )}
                  </div>

                  {/* Stepper Controls */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/8">
                    <button
                      type="button"
                      disabled={stepIdx <= 0}
                      onClick={() => setStepIdx((s) => Math.max(0, s - 1))}
                      className="px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 disabled:opacity-35 text-xs font-bold text-white flex items-center gap-1 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> Prev
                    </button>
                    <span className="text-xs text-slate-400 font-semibold tabular-nums">
                      Action {stepIdx} / {decisionActions.length}
                    </span>
                    <button
                      type="button"
                      disabled={stepIdx >= decisionActions.length}
                      onClick={() =>
                        setStepIdx((s) => Math.min(decisionActions.length, s + 1))
                      }
                      className="px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 disabled:opacity-35 text-xs font-bold text-white flex items-center gap-1 cursor-pointer"
                    >
                      Next <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Selected Step Coach Audit Detail */}
                {activeAudit && (
                  <div className="rounded-2xl bg-sky-500/10 border border-sky-400/30 p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                          GRADE_STYLE[activeAudit.audit.grade]
                        }`}
                      >
                        {activeAudit.audit.grade}
                        {activeAudit.audit.evLossBB > 0
                          ? ` (-${activeAudit.audit.evLossBB.toFixed(2)} bb)`
                          : ''}
                      </span>
                      <span className="text-xs font-semibold text-sky-300 tabular-nums">
                        Equity {activeAudit.analysis.equityPct}% · Best: {activeAudit.audit.bestLabel}
                      </span>
                    </div>
                    <p className="text-xs text-slate-200 leading-relaxed">
                      {activeAudit.analysis.summary}
                    </p>
                  </div>
                )}

                {/* Action Timeline with Inline Grades */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Decision Timeline
                    </span>
                    {auditing && (
                      <span className="flex items-center gap-1 text-[11px] text-sky-300">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Grading hero decisions...
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    {decisionActions.map((a, idx) => {
                      const isHero = a.seat === selectedHand.heroSeat;
                      const item = auditMap.get(idx);
                      const isCurrent = stepIdx === idx + 1;
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => setStepIdx(idx + 1)}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                            isCurrent
                              ? 'bg-white/12 border-[#f5c430]/60'
                              : 'bg-[#13161c] border-white/6 hover:bg-white/6'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-white/8 text-slate-400 w-14 text-center shrink-0">
                              {a.street}
                            </span>
                            <span
                              className={`text-xs font-bold ${
                                isHero ? 'text-[#f5c430]' : 'text-slate-300'
                              }`}
                            >
                              {isHero ? 'Hero' : selectedHand.opponentName}
                            </span>
                            <span className="text-xs text-white font-semibold truncate">
                              {a.type.replace('_', ' ')}
                              {a.added > 0
                                ? ` ${formatPotChips(a.streetTotal, selectedHand.bigBlind)}`
                                : ''}
                            </span>
                          </div>

                          {item && (
                            <span
                              className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                GRADE_STYLE[item.audit.grade]
                              }`}
                            >
                              {item.audit.grade}
                              {item.audit.evLossBB > 0.05
                                ? ` -${item.audit.evLossBB.toFixed(1)}bb`
                                : ''}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
