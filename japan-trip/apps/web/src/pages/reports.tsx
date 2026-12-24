import { CURRENCIES, EXPORT_FORMATS, REPORT_TYPES, type Currency, type ExportFormat, type Report, type ReportColumn, type ReportType } from '@jtrip/shared-types';
import { keepPreviousData } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FilterBar, useFilters } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Card, Loaded, PageHeader, td, th } from '@/components/ui/display';
import { Select } from '@/components/ui/field';
import { download } from '@/lib/api';
import { useTripId, useTripQuery } from '@/lib/queries';
import { cn, money, shortDate } from '@/lib/utils';

const names: Record<ReportType, string> = { summary: 'Trip summary', daily: 'Daily expenses', categories: 'By category', members: 'By traveler', shared: 'Shared expenses', budget: 'Budget comparison', settlements: 'Settlements', 'cash-flow': 'Cash flow', currency: 'Currencies' };
export function Reports() {
  const tripId = useTripId();
  const { params, values, set } = useFilters();
  const type = (REPORT_TYPES as readonly string[]).includes(params.get('report') ?? '') ? (params.get('report') as ReportType) : 'summary';
  const { type: _unused, ...filters } = values;
  const q = useTripQuery<Report>(`/reports/${type}`, filters, { placeholderData: keepPreviousData });
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const save = async (format: ExportFormat) => {
    setBusy(format);
    try { await download(`/trips/${tripId}/reports/${type}/export`, { ...filters, format }); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  return (
    <>
      <PageHeader title="Reports" actions={EXPORT_FORMATS.map((x) => <Button key={x} variant="outline" busy={busy === x} disabled={!!busy || !q.data} onClick={() => void save(x)}><Download />{{ pdf: 'PDF', xlsx: 'Excel', csv: 'CSV' }[x]}</Button>)}>Personal expenses of others are never part of your reports.</PageHeader>
      <div className="mb-4 max-w-xs"><Select label="Report" value={type} onChange={(e) => set({ report: e.target.value })}>{REPORT_TYPES.map((t) => <option key={t} value={t}>{names[t]}</option>)}</Select></div>
      <FilterBar hideType />
      <Loaded query={q}>{(r) => <ReportTable r={r} dim={q.isPlaceholderData} />}</Loaded>
    </>
  );
}
/** Most amounts are in the report currency. Otherwise the row, or the column title, names another one. */
function amount(v: string, r: Report, c: ReportColumn, row: Record<string, string | number | null>): string {
  const known = (x: unknown): x is Currency => typeof x === 'string' && x in CURRENCIES;
  if (known(c.label)) return money(v, c.label);
  if (c.key === 'value') return known(row.unit) ? money(v, row.unit) : v;
  const [from, to] = String(row.pair ?? '').split(' to ');
  if (c.key === 'amount' && known(from)) return money(v, from);
  if (c.key === 'total' && known(to)) return money(v, to);
  return money(v, ['amount', 'in', 'out', 'balance'].includes(c.key) && known(row.currency) ? row.currency : r.currency);
}
function ReportTable({ r, dim }: { r: Report; dim: boolean }) {
  const right = (c: ReportColumn) => ['money', 'number', 'percent'].includes(c.type);
  const cell = (row: Record<string, string | number | null>, c: ReportColumn) => {
    const v = row[c.key];
    if (v === null || v === undefined || v === '') return '–';
    if (c.type === 'money') return amount(String(v), r, c, row);
    return c.type === 'date' ? shortDate(String(v)) : c.type === 'percent' ? `${v}%` : String(v);
  };
  return (
    <Card className={cn('p-0 md:p-0', dim && 'opacity-60')}>
      <div className="px-4 pt-4 pb-2 md:px-5"><h2 className="text-lg">{r.title}</h2>{r.note && <p className="text-sm text-muted">{r.note}</p>}</div>
      {r.rows.length === 0 ? <p className="px-4 py-10 text-center text-muted">Nothing to report for this choice.</p> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr className="border-b">{r.columns.map((c) => <th key={c.key} className={cn(th, 'first:pl-4 last:pr-4 md:first:pl-5 md:last:pr-5', right(c) && 'text-right')}>{c.label}</th>)}</tr></thead>
          <tbody>{r.rows.map((row, i) => <tr key={i} className="border-b last:border-0">{r.columns.map((c) => <td key={c.key} className={cn(td, 'first:pl-4 last:pr-4 md:first:pl-5 md:last:pr-5', c.type !== 'text' && 'whitespace-nowrap', right(c) && 'text-right')}>{cell(row, c)}</td>)}</tr>)}</tbody>
          {r.totals && <tfoot><tr className="border-t-2 border-navy-900 font-medium text-navy-900">{r.columns.map((c, i) => <td key={c.key} className={cn(td, 'first:pl-4 last:pr-4 whitespace-nowrap md:first:pl-5 md:last:pr-5', right(c) && 'text-right')}>{r.totals![c.key] === undefined || r.totals![c.key] === null ? (i === 0 ? 'Total' : '') : cell(r.totals!, c)}</td>)}</tr></tfoot>}
        </table></div>
      )}
    </Card>
  );
}
