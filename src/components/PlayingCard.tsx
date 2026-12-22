import React from 'react';
import type { Card } from '../engine/cards';
import { RANK_CHARS, rankOf, suitOf } from '../engine/cards';

export type CardSize = 'hero' | 'board' | 'villain' | 'sm' | 'xs';

interface PlayingCardProps {
  card?: Card;
  faceDown?: boolean;
  emptySlot?: boolean;
  fourColor?: boolean;
  size?: CardSize;
  highlight?: boolean;
  dimmed?: boolean;
  noAnimate?: boolean;
}

const SIZE_CLASSES: Record<CardSize, string> = {
  hero: 'card-hero',
  board: 'card-board',
  villain: 'card-villain',
  sm: 'card-sm',
  xs: 'card-xs',
};

const RANK_CLASSES: Record<CardSize, string> = {
  hero: 'text-[23px] sm:text-[28px]',
  board: 'text-[20px] sm:text-[25px]',
  villain: 'text-[17px] sm:text-[21px]',
  sm: 'text-[14px] sm:text-[16px]',
  xs: 'text-[11px]',
};

const PIP_CLASSES: Record<CardSize, string> = {
  hero: 'w-[48%] h-[48%]',
  board: 'w-[48%] h-[48%]',
  villain: 'w-[46%] h-[46%]',
  sm: 'w-[46%] h-[46%]',
  xs: 'w-[44%] h-[44%]',
};

function suitColor(suit: number, fourColor: boolean): string {
  if (fourColor) {
    if (suit === 0) return 'text-[#15803d]'; // Clubs - emerald green
    if (suit === 1) return 'text-[#1d4ed8]'; // Diamonds - royal blue
    if (suit === 2) return 'text-[#dc2626]'; // Hearts - crimson
    return 'text-[#18181b]'; // Spades - obsidian
  }
  return suit === 1 || suit === 2 ? 'text-[#dc2626]' : 'text-[#18181b]';
}

const SuitPip: React.FC<{ suit: number; className: string }> = ({ suit, className }) => {
  switch (suit) {
    case 0:
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <circle cx="12" cy="7.3" r="4.1" />
          <circle cx="7.6" cy="13.6" r="4.1" />
          <circle cx="16.4" cy="13.6" r="4.1" />
          <rect x="10.2" y="9.5" width="3.6" height="5" />
          <path d="M11 14C10.8 17.8 9.9 20.1 8.6 21.8H15.4C14.1 20.1 13.2 17.8 13 14Z" />
        </svg>
      );
    case 1:
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M12 2.5L19.2 12L12 21.5L4.8 12Z" />
        </svg>
      );
    case 2:
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M12 21.2C12 21.2 4 15.6 4 9.6C4 6.6 6.3 4.3 9 4.3C10.6 4.3 11.5 5.1 12 6.2C12.5 5.1 13.4 4.3 15 4.3C17.7 4.3 20 6.6 20 9.6C20 15.6 12 21.2 12 21.2Z" />
        </svg>
      );
    case 3:
    default:
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M12 2C8.5 6.8 4 10.5 4 14.5C4 17 6 19 8.4 19C9.8 19 11 18.3 11.7 17.2C11.4 19.3 10.4 20.8 9 22H15C13.6 20.8 12.6 19.3 12.3 17.2C13 18.3 14.2 19 15.6 19C18 19 20 17 20 14.5C20 10.5 15.5 6.8 12 2Z" />
        </svg>
      );
  }
};

export const PlayingCard: React.FC<PlayingCardProps> = ({
  card,
  faceDown = false,
  emptySlot = false,
  fourColor = true,
  size = 'board',
  highlight = false,
  dimmed = false,
  noAnimate = false,
}) => {
  const sizeCls = SIZE_CLASSES[size];

  if (emptySlot) {
    return (
      <div
        className={`${sizeCls} border border-dashed border-white/15 bg-black/15 flex items-center justify-center shrink-0`}
      />
    );
  }

  if (faceDown || card === undefined) {
    return (
      <div
        className={`${sizeCls} relative shrink-0 select-none overflow-hidden border border-white/20 bg-[#1e2636] card-shadow flex items-center justify-center ${
          noAnimate ? '' : 'animate-deal-in'
        }`}
      >
        <div
          className="w-[80%] h-[82%] rounded-[4px] border border-[#f5c430]/30 flex items-center justify-center"
          style={{
            backgroundImage:
              'radial-gradient(circle at center, rgba(245,196,48,0.18) 1px, transparent 1px)',
            backgroundSize: '6px 6px',
          }}
        >
          <span className="text-[10px] font-black tracking-widest text-[#f5c430]/60">A</span>
        </div>
      </div>
    );
  }

  const rChar = RANK_CHARS[rankOf(card)];
  const displayRank = rChar === 'T' ? '10' : rChar;
  const suit = suitOf(card);
  const colorCls = suitColor(suit, fourColor);

  return (
    <div
      className={`${sizeCls} relative shrink-0 select-none bg-[#fdfdfd] border border-black/15 ${colorCls} ${
        highlight ? 'card-shadow-win -translate-y-1' : 'card-shadow'
      } ${dimmed ? 'opacity-45' : ''} ${noAnimate ? '' : 'animate-deal-in'} transition-all duration-150`}
    >
      <span
        className={`absolute top-[5%] left-[8%] font-black leading-none tabular-nums ${
          RANK_CLASSES[size]
        } ${displayRank === '10' ? 'tracking-[-0.1em]' : 'tracking-tight'}`}
      >
        {displayRank}
      </span>
      <SuitPip
        suit={suit}
        className={`absolute bottom-[6%] right-[8%] ${PIP_CLASSES[size]}`}
      />
    </div>
  );
};
