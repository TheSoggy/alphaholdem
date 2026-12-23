import React from 'react';
import {
  BarChart3,
  BookOpen,
  Cpu,
  FlaskConical,
  Grid3X3,
  History,
  Settings,
  ShieldAlert,
  Spade,
  Target,
  Users,
} from 'lucide-react';

export type AppMode = 'play' | 'online' | 'trainer' | 'lab' | 'ranges';

interface TopBarProps {
  mode: AppMode;
  onSelectMode: (mode: AppMode) => void;
  netBB: number;
  savedHandsCount: number;
  leaksCount: number;
  neuralReady: boolean;
  onlineConnected: boolean;
  onOpenReview: () => void;
  onOpenStats: (tab?: 'hud' | 'leaks') => void;
  onOpenSettings: () => void;
}

const TABS: { id: AppMode; label: string; shortLabel: string; icon: React.ReactNode }[] = [
  { id: 'play', label: 'Play AI', shortLabel: 'Play', icon: <Spade className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> },
  { id: 'online', label: 'Online H2H', shortLabel: 'H2H', icon: <Users className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> },
  { id: 'trainer', label: 'Trainer', shortLabel: 'Train', icon: <Target className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> },
  { id: 'lab', label: 'Spot Lab', shortLabel: 'Lab', icon: <FlaskConical className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> },
  { id: 'ranges', label: 'Ranges', shortLabel: 'Charts', icon: <Grid3X3 className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> },
];

export const TopBar: React.FC<TopBarProps> = ({
  mode,
  onSelectMode,
  netBB,
  savedHandsCount,
  leaksCount,
  neuralReady,
  onlineConnected,
  onOpenReview,
  onOpenStats,
  onOpenSettings,
}) => {
  const netFormatted = `${netBB >= 0 ? '+' : ''}${netBB.toFixed(1)}bb`;
  const netColor =
    netBB > 0 ? 'text-emerald-400' : netBB < 0 ? 'text-rose-400' : 'text-slate-300';

  return (
    <header className="safe-top shrink-0 z-30 border-b border-white/10 bg-[#13161c]/95 backdrop-blur px-2.5 sm:px-4 py-1.5">
      <div className="max-w-6xl mx-auto flex items-center justify-between gap-2">
        {/* Brand */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-lg bg-[#f5c430]/15 border border-[#f5c430]/40 flex items-center justify-center text-[#f5c430] font-black text-sm">
            ♠
          </div>
          <div className="flex flex-col leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-bold tracking-tight text-white">AlphaHoldem</span>
              {neuralReady && (
                <span
                  title="Deep-CFR Neural Models Loaded (25bb / 50bb / 100bb / 200bb)"
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-sky-500/15 border border-sky-400/30 text-[9px] font-bold text-sky-300"
                >
                  <Cpu className="w-2.5 h-2.5" />
                  NN
                </span>
              )}
            </div>
            <span className="hidden md:inline text-[10px] text-slate-400 font-medium">
              Deep-CFR · Exploiter · H2H
            </span>
          </div>
        </div>

        {/* Desktop Mode Switcher (hidden on mobile — shown in BottomNav instead!) */}
        <nav
          aria-label="Primary modes"
          className="hidden sm:flex items-center bg-[#1c2029] rounded-xl p-0.5 border border-white/8"
        >
          {TABS.map((t) => {
            const active = mode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectMode(t.id)}
                className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#f5c430] text-[#13161c] shadow-sm'
                    : 'text-slate-300 hover:text-white hover:bg-white/5'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.id === 'online' && onlineConnected && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 ring-2 ring-[#13161c]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right Utility Actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          {leaksCount > 0 && (
            <button
              type="button"
              onClick={() => onOpenStats('leaks')}
              title="Adaptive Leak Report"
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-xs font-bold text-rose-300 cursor-pointer"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span className="tabular-nums">{leaksCount}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onOpenStats('hud')}
            title="Session HUD & Leak Report"
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/8 text-xs font-semibold cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-slate-400" />
            <span className={`tabular-nums ${netColor}`}>{netFormatted}</span>
          </button>

          <button
            type="button"
            onClick={onOpenReview}
            title="Hand History & Review"
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/8 text-xs font-semibold text-slate-200 cursor-pointer"
          >
            {savedHandsCount > 0 ? (
              <History className="w-3.5 h-3.5 text-[#f5c430]" />
            ) : (
              <BookOpen className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span className="hidden lg:inline">Review</span>
            {savedHandsCount > 0 && (
              <span className="text-[10px] font-bold px-1 rounded bg-white/10 text-slate-200 tabular-nums">
                {savedHandsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title="Table & AI Settings"
            className="p-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/8 text-slate-300 hover:text-white cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
};

export const MobileBottomNav: React.FC<{
  mode: AppMode;
  onlineConnected: boolean;
  onSelectMode: (mode: AppMode) => void;
}> = ({ mode, onlineConnected, onSelectMode }) => {
  return (
    <nav
      aria-label="Mobile navigation"
      className="sm:hidden shrink-0 z-30 border-t border-white/10 bg-[#13161c]/98 backdrop-blur px-1.5 pt-1 safe-bottom"
    >
      <div className="grid grid-cols-5 gap-1">
        {TABS.map((t) => {
          const active = mode === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectMode(t.id)}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-bold transition-colors cursor-pointer ${
                active
                  ? 'bg-[#f5c430]/15 text-[#f5c430]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.icon}
              <span>{t.shortLabel}</span>
              {t.id === 'online' && onlineConnected && (
                <span className="absolute top-1 right-3 w-1.5 h-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
};
