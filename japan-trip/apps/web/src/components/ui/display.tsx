import type { UseQueryResult } from '@tanstack/react-query';
import { CloudOff, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { ApiFailure } from '@/lib/api';
import { checkConnection, useOnline } from '@/lib/connection';
import { cn } from '@/lib/utils';
import { Button } from './button';

export const Card = ({ className, ...p }: React.ComponentProps<'section'>) => <section className={cn('rounded-lg border bg-white p-4 md:p-5', className)} {...p} />;
export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-[1.65rem] leading-tight font-black">{title}</h1>
        {children && <p className="mt-1 max-w-[65ch] text-muted">{children}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}
const tones = { neutral: 'bg-navy-100 text-navy-900', good: 'bg-good-soft text-good', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad' };
export const Badge = ({ tone = 'neutral', children }: { tone?: keyof typeof tones; children: ReactNode }) => <span className={cn('inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap', tones[tone])}>{children}</span>;

export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
      <p className="font-display text-lg font-bold text-navy-900">{title}</p>
      <p className="max-w-[45ch] text-muted">{children}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cn('animate-pulse rounded-md bg-navy-100', className)} />;

/** Loading, offline and error states in one place. Shows the last data while it reloads. */
export function Loaded<T>({ query, children, skeleton }: { query: UseQueryResult<T>; children: (data: T) => ReactNode; skeleton?: ReactNode }) {
  const online = useOnline();
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (!online || (query.error instanceof ApiFailure && query.error.code === 'OFFLINE')) return <OfflineNotice />;
  if (query.error) {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border bg-white px-4 py-10 text-center">
        <p className="font-display text-lg font-bold text-navy-900">This could not be loaded</p>
        <p className="max-w-[45ch] text-muted">{query.error.message}</p>
        <Button variant="outline" onClick={() => void query.refetch()}><RotateCw />Try again</Button>
      </div>
    );
  }
  return <div role="status" aria-label="Loading">{skeleton ?? <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-40" /></div>}</div>;
}
export function OfflineNotice() {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border bg-white px-4 py-12 text-center">
      <CloudOff className="size-8 text-navy-500" />
      <p className="font-display text-xl font-bold text-navy-900">You are offline</p>
      <p className="max-w-[45ch] text-muted">This app needs the internet to show and save trip data. It reloads by itself when the connection is back.</p>
      <Button variant="outline" onClick={() => void checkConnection()}><RotateCw />Check again</Button>
    </div>
  );
}
/** Budget use. Color never stands alone: the percentage and the words are always there. */
export function Meter({ value, className }: { value: string | null; className?: string }) {
  const v = Number(value ?? 0);
  return (
    <div className={cn('h-2 overflow-hidden rounded-full bg-navy-100', className)} role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget used">
      <div className={cn('h-full rounded-full', v >= 100 ? 'bg-hinomaru' : v >= 80 ? 'bg-[#d97a06]' : 'bg-navy-700')} style={{ width: `${Math.max(0, Math.min(v, 100))}%` }} />
    </div>
  );
}
export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t px-4 py-3 text-sm">
      <span className="text-muted">Page {page} of {pages}, {total} in total</span>
      <span className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </span>
    </nav>
  );
}
export const th = 'px-3 py-2 text-left text-sm font-medium text-muted whitespace-nowrap';
export const td = 'px-3 py-2.5 align-top';
