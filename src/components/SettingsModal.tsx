import React, { useState } from 'react';
import { RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import { OPPONENT_ARCHETYPES } from '../engine/exploiter';
import type { BotDifficulty, GameFormat } from '../engine/types';
import type { AppSettings } from '../utils/storage';

interface SettingsModalProps {
  settings: AppSettings;
  onSave: (next: AppSettings, resetTable: boolean) => void;
  onClose: () => void;
}

const ARCHETYPE_ORDER: BotDifficulty[] = ['adaptive', 'gto', 'nit', 'station', 'maniac'];

const EXPLOIT_LEVELS = [
  { val: 0.6, label: 'Subtle' },
  { val: 1.0, label: 'Balanced' },
  { val: 1.45, label: 'Ruthless' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<AppSettings>(settings);

  const needsReset =
    draft.format !== settings.format ||
    draft.startingBB !== settings.startingBB ||
    draft.difficulty !== settings.difficulty;

  const ToggleRow: React.FC<{
    label: string;
    sub: string;
    checked: boolean;
    onChange: (v: boolean) => void;
  }> = ({ label, sub, checked, onChange }) => (
    <label className="flex items-center justify-between gap-3 py-2 cursor-pointer">
      <div>
        <div className="text-sm font-semibold text-white">{label}</div>
        <div className="text-xs text-slate-400">{sub}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
          checked ? 'bg-[#f5c430]' : 'bg-white/15'
        }`}
      >
        <div
          className={`w-5 h-5 rounded-full bg-[#13161c] shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md max-h-[90dvh] bg-[#1c2029] border border-white/12 rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden animate-sheet-up">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <h2 className="text-base font-bold text-white">Table & AI Settings</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-4 py-3 space-y-4">
          {/* Nickname */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
              Your Display Name
            </label>
            <input
              type="text"
              maxLength={18}
              value={draft.playerName}
              onChange={(e) => setDraft({ ...draft, playerName: e.target.value })}
              className="w-full px-3 py-2 rounded-xl bg-[#13161c] border border-white/12 text-sm text-white focus:outline-none focus:border-[#f5c430]"
              placeholder="Hero"
            />
          </div>

          {/* AI Opponent Archetype */}
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
              AI Opponent
            </div>
            <div className="space-y-1.5">
              {ARCHETYPE_ORDER.map((id) => {
                const a = OPPONENT_ARCHETYPES[id];
                const active = draft.difficulty === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setDraft({ ...draft, difficulty: id })}
                    className={`w-full p-2.5 rounded-xl border text-left transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                      active
                        ? 'bg-[#f5c430]/15 border-[#f5c430] text-white'
                        : 'bg-[#13161c] border-white/10 text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-bold flex items-center gap-1.5">
                        {a.name}
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-slate-300 font-semibold">
                          {a.badge}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{a.shortDesc}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Adaptive Exploit Intensity */}
          {draft.difficulty === 'adaptive' && (
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Exploitation Intensity
              </div>
              <div className="grid grid-cols-3 gap-1 bg-[#13161c] p-1 rounded-xl border border-white/10">
                {EXPLOIT_LEVELS.map((lv) => (
                  <button
                    key={lv.label}
                    type="button"
                    onClick={() => setDraft({ ...draft, exploitStrength: lv.val })}
                    className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                      Math.abs(draft.exploitStrength - lv.val) < 0.1
                        ? 'bg-[#f5c430] text-[#13161c]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {lv.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Format & Stack Depth */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Format
              </div>
              <div className="flex bg-[#13161c] p-1 rounded-xl border border-white/10">
                {(['cash', 'sng'] as GameFormat[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setDraft({ ...draft, format: f })}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                      draft.format === f
                        ? 'bg-[#f5c430] text-[#13161c]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {f === 'cash' ? 'Cash' : 'SNG Match'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Starting Stack
              </div>
              <div className="grid grid-cols-4 gap-1 bg-[#13161c] p-1 rounded-xl border border-white/10">
                {([25, 50, 100, 200] as const).map((bb) => (
                  <button
                    key={bb}
                    type="button"
                    onClick={() => setDraft({ ...draft, startingBB: bb })}
                    className={`py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                      draft.startingBB === bb
                        ? 'bg-[#f5c430] text-[#13161c]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {bb}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Toggles */}
          <div className="divide-y divide-white/8 border-t border-white/8 pt-1">
            <ToggleRow
              label="TV-Style All-In Runouts"
              sub="Pause per street with live win% equity badges on all-ins"
              checked={draft.allInRunoutDrama}
              onChange={(v) => setDraft({ ...draft, allInRunoutDrama: v })}
            />
            <ToggleRow
              label="4-Color Deck"
              sub="Green clubs, blue diamonds, red hearts, black spades"
              checked={draft.fourColor}
              onChange={(v) => setDraft({ ...draft, fourColor: v })}
            />
            <ToggleRow
              label="Show Amounts in BB"
              sub="Display stacks & bets in Big Blinds instead of dollars"
              checked={draft.displayBB}
              onChange={(v) => setDraft({ ...draft, displayBB: v })}
            />
            <ToggleRow
              label="Auto Top-Up (Cash)"
              sub="Automatically refill below starting stack between hands"
              checked={draft.autoTopUp}
              onChange={(v) => setDraft({ ...draft, autoTopUp: v })}
            />
            <ToggleRow
              label="Live Coach Hint Pill"
              sub="Show quick recommended action & equity on the table"
              checked={draft.showLiveCoachHint}
              onChange={(v) => setDraft({ ...draft, showLiveCoachHint: v })}
            />
            <div className="flex items-center justify-between py-2">
              <div className="flex items-center gap-2">
                {draft.soundEnabled ? (
                  <Volume2 className="w-4 h-4 text-[#f5c430]" />
                ) : (
                  <VolumeX className="w-4 h-4 text-slate-400" />
                )}
                <div>
                  <div className="text-sm font-semibold text-white">Sound Effects</div>
                  <div className="text-xs text-slate-400">Card deals, chips & showdown chimes</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDraft({ ...draft, soundEnabled: !draft.soundEnabled })}
                className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer ${
                  draft.soundEnabled ? 'bg-[#f5c430]' : 'bg-white/15'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-[#13161c] shadow transition-transform ${
                    draft.soundEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        <div className="p-3 border-t border-white/10 flex items-center gap-2 bg-[#171b23]">
          <button
            type="button"
            onClick={() => onSave(draft, true)}
            className="px-3 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            New Match
          </button>
          <button
            type="button"
            onClick={() => onSave(draft, needsReset)}
            className="flex-1 py-2.5 rounded-xl bg-[#f5c430] hover:bg-[#fbd04c] text-[#13161c] font-black text-sm cursor-pointer"
          >
            {needsReset ? 'Apply & Restart Table' : 'Save Settings'}
          </button>
        </div>
      </div>
    </div>
  );
};
