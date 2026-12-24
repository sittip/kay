import type { Currency } from '@jtrip/shared-types';
import { Table2, ChartColumn } from 'lucide-react';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { compact, money } from '@/lib/utils';
import { Button } from './ui/button';
import { Card, td, th } from './ui/display';

export interface Series { key: string; name: string; color: string }
type Row = { name: string } & Record<string, string>;
const axis = { fill: '#566072', fontSize: 13 };

/** One chart with a hover readout and the same numbers as a table. Text stays in ink; color marks the series. */
export function BarPanel({ title, note, rows, series, currency, columns, empty, className }: { title: string; note?: string | undefined; rows: Row[]; series: Series[]; currency: Currency; columns?: boolean; empty: string; className?: string }) {
  const [table, setTable] = useState(false);
  const has = rows.some((r) => series.some((s) => Number(r[s.key]) !== 0));
  const data = rows.map((r) => ({ ...r, ...Object.fromEntries(series.map((s) => [s.key, Number(r[s.key])])) }));
  const size = 14;
  const bars = series.map((s) => <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} maxBarSize={columns ? 24 : size} radius={columns ? [4, 4, 0, 0] : [0, 4, 4, 0]} isAnimationActive={false} />);
  return (
    <Card className={className}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div><h2 className="text-lg">{title}</h2>{note && <p className="text-sm text-muted">{note}</p>}</div>
        {has && <Button variant="ghost" size="sm" onClick={() => setTable(!table)} className="-mt-1 -mr-2 text-muted">{table ? <ChartColumn /> : <Table2 />}{table ? 'Chart' : 'Table'}<span className="sr-only"> of {title}</span></Button>}
      </div>
      {!has ? <p className="py-10 text-center text-muted">{empty}</p> : table ? (
        <div className="max-h-80 overflow-auto"><table className="w-full">
          <thead className="sticky top-0 bg-white"><tr className="border-b"><th className={th}><span className="sr-only">Name</span></th>{series.map((s) => <th key={s.key} className={`${th} text-right`}>{s.name}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i} className="border-b last:border-0"><td className={td}>{r.name}</td>{series.map((s) => <td key={s.key} className={`${td} text-right whitespace-nowrap`}>{money(r[s.key], currency)}</td>)}</tr>)}</tbody>
        </table></div>
      ) : (
        <>
          {series.length > 1 && <ul className="mb-2 flex flex-wrap gap-4 text-sm">{series.map((s) => <li key={s.key} className="flex items-center gap-2"><span aria-hidden className="size-3 rounded-sm" style={{ background: s.color }} />{s.name}</li>)}</ul>}
          <div style={{ height: columns ? 260 : Math.max(120, rows.length * (series.length > 1 ? 50 : 38) + 30) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout={columns ? 'horizontal' : 'vertical'} margin={{ top: 4, right: 12, bottom: 0, left: 0 }} barGap={2} accessibilityLayer>
                <CartesianGrid stroke="#e8ecf2" horizontal={!!columns} vertical={!columns} />
                {columns ? <XAxis dataKey="name" tick={axis} tickLine={false} axisLine={{ stroke: '#c3cede' }} minTickGap={12} /> : <XAxis type="number" tick={axis} tickFormatter={compact} tickLine={false} axisLine={false} />}
                {columns ? <YAxis tick={axis} tickFormatter={compact} tickLine={false} axisLine={false} width={44} /> : <YAxis type="category" dataKey="name" tick={axis} tickLine={false} axisLine={{ stroke: '#c3cede' }} width={128} interval={0} />}
                <Tooltip cursor={{ fill: '#eef2f7' }} content={({ active, payload, label }) => active && payload?.length ? (
                  <div className="rounded-md border bg-white px-3 py-2 text-sm shadow-lg"><p className="font-medium text-navy-900">{label}</p>{payload.map((p) => <p key={String(p.dataKey)} className="flex items-center gap-2"><span aria-hidden className="size-2.5 rounded-sm" style={{ background: p.color }} />{series.length > 1 && <span className="text-muted">{p.name}</span>}<span className="ml-auto font-medium">{money(String((p.payload as Row)[String(p.dataKey)]), currency)}</span></p>)}</div>
                ) : null} />
                {bars}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Card>
  );
}
