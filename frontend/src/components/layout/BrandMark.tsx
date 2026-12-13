// File: frontend/src/components/layout/BrandMark.tsx
// ASSET HUB logo: an isometric storage box on a navy tile. Pure SVG, so it stays crisp and needs no asset request.
import { cn } from '@/lib/utils';

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={cn('size-9 shrink-0', className)} aria-hidden="true">
      <defs>
        <linearGradient id="iams-tile" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4c76b8" />
          <stop offset="1" stopColor="#1a3662" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="10" fill="url(#iams-tile)" />
      <rect x="0.5" y="0.5" width="39" height="39" rx="9.5" fill="none" stroke="#fff" strokeOpacity="0.18" />
      {/* box: top face, left face, right face */}
      <path d="M20 9.5 30 14.8 20 20.1 10 14.8Z" fill="#fff" />
      <path d="M10 14.8 20 20.1V31L10 25.7Z" fill="#fff" fillOpacity="0.55" />
      <path d="M30 14.8 20 20.1V31L30 25.7Z" fill="#fff" fillOpacity="0.8" />
      {/* tape line across the lid */}
      <path d="M15 12.15 25 17.45" stroke="#2f5899" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
