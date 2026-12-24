import type { AuditEntry, Page } from '@jtrip/shared-types';
import { useState } from 'react';
import { useTripQuery } from '@/lib/queries';
import { dateTime } from '@/lib/utils';
import { Loaded, Pager } from './ui/display';

export function Activity({ path }: { path: string }) {
  const [page, setPage] = useState(1);
  const q = useTripQuery<Page<AuditEntry>>(path, { page });
  return <Loaded query={q}>{(d) => d.items.length === 0 ? <p className="py-6 text-center text-muted">Nothing has happened yet.</p> : (
    <>
      <ul className="divide-y">{d.items.map((a) => (
        <li key={a.id} className="py-2.5"><p><strong className="font-medium text-navy-900">{a.actorName ?? 'The system'}</strong> {a.summary.charAt(0).toLowerCase() + a.summary.slice(1)}</p><p className="text-sm text-muted">{dateTime(a.createdAt)}</p>
          {a.changes.length > 0 && <ul className="mt-1 text-sm break-words text-muted">{a.changes.map((c) => <li key={c.field}>{c.field}: {c.from ?? 'empty'} changed to {c.to ?? 'empty'}</li>)}</ul>}</li>
      ))}</ul>
      <Pager {...d} onPage={setPage} />
    </>
  )}</Loaded>;
}
