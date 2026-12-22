import React from 'react';
import {
  BarChart3,
  BookOpen,
  Grid3X3,
  History,
  Settings,
  Spade,
  Target,
  Users,
} from 'lucide-react';

export type AppMode = 'play' | 'online' | 'trainer' | 'ranges';

interface TopBarProps {
  mode: AppMode;
  onSelectMode: (mode: AppMode) => void;
  netBB: number;
  savedHandsCount: number;
  onlineConnected: boolean;
  onOpenReview: () => void;
  onOpenStats: () => void;
  onOpenSettings: () => void;
}

const TABS: { id: AppMode; label: string; shortLabel: string; icon: React.ReactNode }[] = [
  { id: 'play', label: 'Play AI', shortLabel: 'Play', icon: <Spade className="w-3.5 h-3.5" /> },
  { id: 'online', label: 'Online H2H', shortLabel: 'H2H', icon: <Users className="w-3.5 h-3.5" /> },
  {
    id: 'trainer',
    label: 'Spot Trainer',
    shortLabel: 'Train',
    icon: <Target className="w-3.5 h-3.5" />,
  },
  { id: 'ranges', label: 'Ranges', shortLabel: 'Charts', icon: <Grid3X3 className="w-3.5 h-3.5" /> },
];

export const TopBar: React.FC<TopBarProps> = ({
  mode,
  onSelectMode,
  netBB,
  savedHandsCount,
  onlineConnected,
  onOpenReview,
  onOpenStats,
  onOpenSettings,
}) => {
  const netFormatted = `${netBB >= 0 ? '+' : ''}${netBB.toFixed(1)}bb`;
  const netColor =
    netBB > 0 ? 'text-emerald-400' : netBB < 0 ? 'text-rose-400' : 'text-slate-300';

  return (
    <header className="safe-top shrink-0 z-30 border-b border-white/10 bg-[#13161c]/95 backdrop-blur px-2 sm:px-4 py-1.5">
      <div className="max-w-5xl mx-auto flex items-center justify-between gap-1.5">
        {/* Brand */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="w-7 h-7 rounded-lg bg-[#f5c430]/15 border border-[#f5c430]/40 flex items-center justify-center text-[#f5c430] font-black text-sm">
            ♠
          </div>
          <div className="hidden md:flex flex-col leading-tight">
            <span className="text-sm font-bold tracking-tight text-white">AlphaHoldem</span>
            <span className="text-[10px] text-slate-400 font-medium">HUNL · GTO & H2H</span>
          </div>
        </div>

        {/* Center Mode Switcher */}
        <nav
          aria-label="Primary modes"
          className="flex items-center bg-[#1c2029] rounded-xl p-0.5 border border-white/8"
        >
          {TABS.map((t) => {
            const active = mode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectMode(t.id)}
                className={`relative flex items-center gap-1 px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#f5c430] text-[#13161c] shadow-sm'
                    : 'text-slate-300 hover:text-white hover:bg-white/5'
                }`}
              >
                {t.icon}
                <span className="sm:hidden">{t.shortLabel}</span>
                <span className="hidden sm:inline">{t.label}</span>
                {t.id === 'online' && onlineConnected && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 ring-2 ring-[#13161c]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right Actions */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onOpenStats}
            title="Session Stats"
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/8 text-xs font-semibold cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-slate-400" />
            <span className={`tabular-nums hidden min-[420px]:inline ${netColor}`}>
              {netFormatted}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenReview}
            title="Hand History & Review"
            className="relative flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/8 text-xs font-semibold text-slate-200 cursor-pointer"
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
            title="Table Settings"
            className="p-1.5 rounded-lg bg-[#1c2029] hover:bg-white/10 border border-white/8 text-slate-300 hover:text-white cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
};
