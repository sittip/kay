// File: frontend/src/components/charts/charts.tsx
// Small SVG/HTML charts for the dashboard (no chart library).
// Colour by job: two categorical series use the validated pair blue #257de0 / orange #f47230
// (adjacent CVD ΔE 26.6, normal-vision ΔE 35.2). Orange is below 3:1 on white, so every chart
// carries direct labels or a table view; text always uses text colours, never the series colour.
// Marks: thin bars with 4px rounded data-ends on the baseline, a 2px gap between neighbouring
// bars, a recessive grid, and a hover tooltip on every mark.
import { useId, useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const SERIES = ['#257de0', '#f47230'] as const;

export interface BarSeries {
  key: string;
  label: string;
  color: string;
}

export interface GroupedBarDatum {
  label: string;
  /** Full label for the tooltip / table (e.g. "ธันวาคม 2569"). */
  fullLabel: string;
  values: Record<string, number>;
}

/** Rounded "nice" maximum for an axis. */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(max));
  const f = max / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

/** Bar path with 4px rounded top corners, square at the baseline. */
export function barPath(x: number, y: number, w: number, h: number, r = 4): string {
  if (h <= 0 || w <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function Legend({ series }: { series: BarSeries[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2.5 rounded-sm" style={{ background: s.color }} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Grouped vertical bars (one group per category, ≤ 2 series). Hovering a group shows every value of
 * that group; the y axis has a few recessive grid lines.
 */
export function GroupedBarChart({
  data,
  series,
  formatValue,
  formatAxis,
  ariaLabel,
}: {
  data: GroupedBarDatum[];
  series: BarSeries[];
  formatValue: (n: number) => string;
  formatAxis: (n: number) => string;
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 640;
  const height = 220;
  const pad = { top: 12, right: 8, bottom: 24, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = niceMax(Math.max(0, ...data.flatMap((d) => series.map((s) => d.values[s.key] ?? 0))));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const groupW = plotW / Math.max(data.length, 1);
  const barW = Math.max(2, Math.min(18, (groupW * 0.7 - 2 * (series.length - 1)) / series.length));
  const y = (v: number) => pad.top + plotH - (Math.max(v, 0) / max) * plotH;
  const active = hover !== null ? data[hover] : null;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={ariaLabel} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth={1} />
            <text x={pad.left - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="#6b7280">
              {formatAxis(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const gx = pad.left + i * groupW;
          const total = barW * series.length + 2 * (series.length - 1);
          const x0 = gx + (groupW - total) / 2;
          return (
            <g key={d.label}>
              {hover === i && <rect x={gx} y={pad.top} width={groupW} height={plotH} fill="#f3f4f6" />}
              {series.map((s, j) => {
                const v = d.values[s.key] ?? 0;
                return <path key={s.key} d={barPath(x0 + j * (barW + 2), y(v), barW, pad.top + plotH - y(v))} fill={s.color} />;
              })}
              <text x={gx + groupW / 2} y={height - 8} textAnchor="middle" fontSize={10} fill="#6b7280">
                {d.label}
              </text>
              {/* Hit target: the whole group column, wider than the marks. */}
              <rect
                x={gx}
                y={pad.top}
                width={groupW}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                tabIndex={0}
                aria-label={`${d.fullLabel}: ${series.map((s) => `${s.label} ${formatValue(d.values[s.key] ?? 0)}`).join(', ')}`}
              />
            </g>
          );
        })}
        <line x1={pad.left} x2={width - pad.right} y1={pad.top + plotH} y2={pad.top + plotH} stroke="#9ca3af" strokeWidth={1} />
      </svg>
      {active && hover !== null && (
        <div
          role="tooltip"
          className="pointer-events-none absolute top-2 z-10 min-w-40 whitespace-nowrap rounded-md border bg-white px-3 py-2 text-xs shadow-md"
          style={{
            left: `${((pad.left + (hover + 0.5) * groupW) / width) * 100}%`,
            transform: hover > data.length / 2 ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)',
          }}
        >
          <p className="mb-1 font-medium text-navy-900">{active.fullLabel}</p>
          {series.map((s) => (
            <p key={s.key} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden className="inline-block size-2 rounded-sm" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="tabular-nums text-foreground">{formatValue(active.values[s.key] ?? 0)}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export interface HBarDatum {
  key: string;
  label: ReactNode;
  value: number;
  display: string;
  hint?: string;
}

/** Horizontal bars (one series) with the value as a direct label; ranked lists, part counts. */
export function HorizontalBars({ data, color = SERIES[0], ariaLabel, empty }: { data: HBarDatum[]; color?: string; ariaLabel: string; empty: ReactNode }) {
  const [hover, setHover] = useState<string | null>(null);
  const max = useMemo(() => Math.max(0, ...data.map((d) => d.value)), [data]);
  const id = useId();
  if (data.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="space-y-2" aria-label={ariaLabel}>
      {data.map((d) => (
        <li
          key={d.key}
          className={cn('relative grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 rounded px-1 text-sm', hover === d.key && 'bg-muted/60')}
          onMouseEnter={() => setHover(d.key)}
          onMouseLeave={() => setHover(null)}
          aria-describedby={d.hint ? `${id}-${d.key}` : undefined}
        >
          <span className="truncate text-foreground">{d.label}</span>
          <span className="h-3 rounded-r bg-transparent" aria-hidden>
            <span
              className="block h-full rounded-r-[4px]"
              style={{ width: max > 0 ? `${Math.max((d.value / max) * 100, d.value > 0 ? 1.5 : 0)}%` : 0, background: color }}
            />
          </span>
          <span className="text-right tabular-nums text-foreground">{d.display}</span>
          {d.hint && hover === d.key && (
            <span id={`${id}-${d.key}`} role="tooltip" className="pointer-events-none absolute -top-8 left-40 z-10 rounded-md border bg-white px-2 py-1 text-xs shadow-md">
              {d.hint}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
