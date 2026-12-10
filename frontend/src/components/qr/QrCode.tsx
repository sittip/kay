// File: frontend/src/components/qr/QrCode.tsx
// Crisp, printable QR code as inline SVG (scales to any size; no canvas, no network).
import { useMemo } from 'react';
import { qrMatrix } from '@/lib/qr';
import { cn } from '@/lib/utils';

export function QrCode({ value, className, title }: { value: string; className?: string; title?: string }) {
  const { size, path } = useMemo(() => qrMatrix(value), [value]);
  const quiet = 2; // quiet zone in modules (labels have their own white margin)
  const box = size + quiet * 2;
  return (
    <svg
      viewBox={`-${quiet} -${quiet} ${box} ${box}`}
      className={cn('block bg-white', className)}
      role="img"
      aria-label={title ?? value}
      shapeRendering="crispEdges"
      data-qr={value}
    >
      <rect x={-quiet} y={-quiet} width={box} height={box} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
