import React, { useState } from 'react';
import {
  Check,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  KeyRound,
  Loader2,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { OPPONENT_ARCHETYPES } from '../engine/exploiter';
import type { BotDifficulty, GameFormat } from '../engine/types';
import { generateSyncKey, isValidSyncKey, normalizeSyncKey } from '../net/syncClient';
import type { AppSettings } from '../utils/storage';

interface SettingsModalProps {
  settings: AppSettings;
  onSave: (next: AppSettings, resetTable: boolean) => void;
  onSyncPush?: (syncKey: string, draftSettings: AppSettings) => Promise<string>;
  onSyncPull?: (syncKey: string) => Promise<string>;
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
  onSyncPush,
  onSyncPull,
  onClose,
}) => {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [syncBusy, setSyncBusy] = useState<'push' | 'pull' | null>(null);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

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

  const handleCopyKey = () => {
    const clean = normalizeSyncKey(draft.syncKey);
    if (!clean) return;
    navigator.clipboard?.writeText(clean).then(() => {
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1500);
    });
  };

  const handlePush = async () => {
    if (!onSyncPush) return;
    const clean = normalizeSyncKey(draft.syncKey);
    if (!isValidSyncKey(clean)) {
      setSyncMsg('Enter or generate a valid Sync Key (6+ characters) first.');
      return;
    }
    setSyncBusy('push');
    setSyncMsg(null);
    const updatedDraft = { ...draft, syncKey: clean };
    setDraft(updatedDraft);
    const msg = await onSyncPush(clean, updatedDraft);
    setSyncMsg(msg);
    setSyncBusy(null);
  };

  const handlePull = async () => {
    if (!onSyncPull) return;
    const clean = normalizeSyncKey(draft.syncKey);
    if (!isValidSyncKey(clean)) {
      setSyncMsg('Enter your Sync Key from your other device first.');
      return;
    }
    setSyncBusy('pull');
    setSyncMsg(null);
    setDraft((prev) => ({ ...prev, syncKey: clean }));
    const msg = await onSyncPull(clean);
    setSyncMsg(msg);
    setSyncBusy(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md max-h-[90dvh] bg-[#1c2029] border border-white/12 rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden animate-sheet-up">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <h2 className="text-base font-bold text-white">Table, AI & Cloud Sync</h2>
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

          {/* Cross-Device Cloud Sync */}
          {onSyncPush && onSyncPull && (
            <div className="rounded-2xl bg-[#13161c] border border-sky-400/25 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Cloud className="w-4 h-4 text-sky-400" />
                  <span className="text-xs font-black uppercase tracking-wider text-sky-300">
                    Cloud Sync (Phone ↔ Desktop)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const key = generateSyncKey();
                    setDraft((prev) => ({ ...prev, syncKey: key }));
                    setSyncMsg('New key generated — tap Push Now to save your vault.');
                  }}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 text-[10px] font-bold text-slate-200 cursor-pointer"
                >
                  <KeyRound className="w-3 h-3 text-[#f5c430]" /> Generate
                </button>
              </div>
              <p className="text-[11px] text-slate-400 leading-snug">
                Zero-password sync key for your Stats, Bayesian Leak Profile, Hand History, and Settings across devices.
              </p>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  maxLength={40}
                  value={draft.syncKey}
                  onChange={(e) =>
                    setDraft({ ...draft, syncKey: e.target.value.toUpperCase() })
                  }
                  placeholder="e.g. ALPHA-7K9M-3X2P"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#1c2029] border border-white/12 text-xs font-mono text-white tracking-wider focus:outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  disabled={!draft.syncKey.trim()}
                  onClick={handleCopyKey}
                  className="px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 disabled:opacity-35 text-xs font-bold text-slate-200 cursor-pointer"
                  title="Copy Sync Key"
                >
                  {copiedKey ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={syncBusy !== null}
                  onClick={handlePush}
                  className="py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-xs font-bold text-sky-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {syncBusy === 'push' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CloudUpload className="w-3.5 h-3.5" />
                  )}
                  Push Now
                </button>
                <button
                  type="button"
                  disabled={syncBusy !== null}
                  onClick={handlePull}
                  className="py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 text-xs font-bold text-emerald-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {syncBusy === 'pull' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CloudDownload className="w-3.5 h-3.5" />
                  )}
                  Pull from Cloud
                </button>
              </div>
              {syncMsg && (
                <div className="text-[11px] font-semibold text-amber-300 leading-snug">
                  {syncMsg}
                </div>
              )}
            </div>
          )}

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

          {/* Table Felt Theme */}
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
              Table Felt Theme
            </div>
            <div className="grid grid-cols-4 gap-1.5 bg-[#13161c] p-1 rounded-xl border border-white/10">
              {(
                [
                  { id: 'emerald', label: 'Emerald', swatch: '#1d4a3a' },
                  { id: 'midnight', label: 'Midnight', swatch: '#1b365d' },
                  { id: 'slate', label: 'Matte', swatch: '#29303d' },
                  { id: 'high-contrast', label: 'Hi-Con', swatch: '#090c12' },
                ] as const
              ).map((th) => (
                <button
                  key={th.id}
                  type="button"
                  onClick={() => setDraft({ ...draft, feltTheme: th.id })}
                  className={`py-1.5 px-1 rounded-lg text-[11px] font-bold flex flex-col items-center gap-1 cursor-pointer ${
                    draft.feltTheme === th.id
                      ? 'bg-[#f5c430] text-[#13161c]'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <span
                    className="w-4 h-4 rounded-full border border-white/30"
                    style={{ background: th.swatch }}
                  />
                  {th.label}
                </button>
              ))}
            </div>
          </div>

          {/* Custom Postflop Bet-Sizing Presets */}
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
              Postflop Bet Sizing Presets (% Pot)
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#13161c] border border-white/12"
                >
                  <span className="text-[10px] font-bold text-slate-400">#{idx + 1}</span>
                  <input
                    type="number"
                    min={15}
                    max={300}
                    step={5}
                    value={draft.betPresets[idx]}
                    onChange={(e) => {
                      const val = Math.max(15, Math.min(300, Number(e.target.value) || 33));
                      const next: [number, number, number] = [...draft.betPresets];
                      next[idx] = val;
                      setDraft({ ...draft, betPresets: next });
                    }}
                    className="w-full bg-transparent text-xs font-black text-white tabular-nums focus:outline-none text-right"
                  />
                  <span className="text-[10px] text-slate-400 font-bold">%</span>
                </div>
              ))}
            </div>
          </div>

          {/* Cash Game Realism Rules */}
          <div className="rounded-2xl bg-[#13161c] border border-amber-400/20 p-3 space-y-2">
            <div className="text-xs font-black uppercase tracking-wider text-[#f5c430]">
              Live Cash Realism Rules
            </div>
            <div className="divide-y divide-white/8">
              <ToggleRow
                label="Run It Twice (All-In)"
                sub="Deal two independent boards on HU all-ins and split the pot 50/50"
                checked={draft.runItTwice}
                onChange={(v) => setDraft({ ...draft, runItTwice: v })}
              />
              <ToggleRow
                label="Big Blind Ante"
                sub="BB posts a dead ante (0.5bb HU / 1bb 6-Max) before the flop"
                checked={draft.bbAnte}
                onChange={(v) => setDraft({ ...draft, bbAnte: v })}
              />
              <ToggleRow
                label="Live Straddle (2x BB)"
                sub="Adds a 2x blind straddle (BTN in HU, UTG in 6-Max)"
                checked={draft.straddleEnabled}
                onChange={(v) => setDraft({ ...draft, straddleEnabled: v })}
              />
            </div>
            <div className="pt-1">
              <div className="text-[11px] font-bold text-slate-300 mb-1.5">
                Bomb Pots (5bb Ante Straight to Flop)
              </div>
              <div className="grid grid-cols-3 gap-1 bg-[#1c2029] p-1 rounded-xl border border-white/10">
                {(
                  [
                    { val: 0, label: 'Off' },
                    { val: 5, label: 'Every 5th' },
                    { val: 10, label: 'Every 10th' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => setDraft({ ...draft, bombPotEvery: opt.val })}
                    className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                      draft.bombPotEvery === opt.val
                        ? 'bg-[#f5c430] text-[#13161c]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Toggles */}
          <div className="divide-y divide-white/8 border-t border-white/8 pt-1">
            <ToggleRow
              label="Live GTO Action Grade Toast"
              sub="Instant grade badge + EV loss tracking after every decision"
              checked={draft.liveGradeToast}
              onChange={(v) => setDraft({ ...draft, liveGradeToast: v })}
            />
            <ToggleRow
              label="Mixed-Strategy RNG Pill"
              sub="Auto-rolls 1–100 on every decision to execute mixed GTO frequencies"
              checked={draft.showRngPill}
              onChange={(v) => setDraft({ ...draft, showRngPill: v })}
            />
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
