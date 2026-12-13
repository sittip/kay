// File: frontend/src/pages/system/AuditLogsPage.tsx
// Read-only audit trail (audit.read): who did what, when, with the values before and after.
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { type AuditLog, useAuditFacets, useAuditLogs } from '@/api/system';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';

const PAGE_SIZE = 25;

function ValuesBlock({ label, value }: { label: string; value: AuditLog['oldValues'] }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="mb-1 text-xs font-semibold text-muted-foreground">{label}</p>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-[11px] leading-snug">{value ? JSON.stringify(value, null, 2) : '—'}</pre>
    </div>
  );
}

export function AuditLogsPage() {
  const { t, dateTime } = useI18n();
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = params.get('search') ?? '';
  const action = params.get('action') ?? '';
  const entityType = params.get('entityType') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const [searchInput, setSearchInput] = useState(search);
  const [open, setOpen] = useState<string | null>(null);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };

  useEffect(() => {
    const handle = setTimeout(() => {
      if (window.location.pathname !== pathname) return;
      if (searchInput.trim() !== search) update({ search: searchInput.trim() });
    }, 300);
    return () => clearTimeout(handle);
  }, [searchInput]);

  const facets = useAuditFacets();
  const rangeInvalid = from !== '' && to !== '' && from > to;
  const logs = useAuditLogs({
    page,
    pageSize: PAGE_SIZE,
    search: search || undefined,
    action: action || undefined,
    entityType: entityType || undefined,
    from: from || undefined,
    to: rangeInvalid ? undefined : to || undefined,
  });
  const totalPages = logs.data?.meta.totalPages ?? 1;

  return (
    <>
      <PageHeader title={t('audit.title')} description={t('audit.subtitle')} />
      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-2 xl:grid-cols-5">
          <div className="relative xl:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('common.search')}
              placeholder={t('audit.searchPlaceholder')}
              className="pl-9"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <Select aria-label={t('audit.action')} value={action} onChange={(e) => update({ action: e.target.value })}>
            <option value="">
              {t('audit.action')}: {t('common.all')}
            </option>
            {facets.data?.actions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
          <Select aria-label={t('audit.entity')} value={entityType} onChange={(e) => update({ entityType: e.target.value })}>
            <option value="">
              {t('audit.entity')}: {t('common.all')}
            </option>
            {facets.data?.entityTypes.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
          <div className="flex gap-2">
            <Input type="date" aria-label={t('audit.from')} value={from} max={to || undefined} onChange={(e) => update({ from: e.target.value })} />
            <Input type="date" aria-label={t('audit.to')} value={to} min={from || undefined} onChange={(e) => update({ to: e.target.value })} />
          </div>
        </div>
        {rangeInvalid && (
          <div className="p-4">
            <Alert variant="warning">{t('audit.rangeInvalid')}</Alert>
          </div>
        )}

        {logs.error ? (
          <div className="p-4">
            <Alert variant="error">{(logs.error as Error).message}</Alert>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('audit.time')}</TableHead>
                <TableHead>{t('audit.actor')}</TableHead>
                <TableHead>{t('audit.action')}</TableHead>
                <TableHead>{t('audit.entity')}</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">{t('audit.details')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.isPending &&
                Array.from({ length: 6 }, (_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={5}>
                      <Skeleton className="h-6" />
                    </TableCell>
                  </TableRow>
                ))}
              {logs.data?.data.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    {t('audit.empty')}
                  </TableCell>
                </TableRow>
              )}
              {logs.data?.data.map((log) => (
                <Fragment key={log.id}>
                  <TableRow className="hover:bg-muted/50">
                    <TableCell className="whitespace-nowrap text-xs">{dateTime(log.occurredAt)}</TableCell>
                    <TableCell>
                      <p className="text-sm">{log.actorName ?? t('audit.system')}</p>
                      <p className="text-xs text-muted-foreground">{log.actorEmail ?? ''}</p>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{log.action}</TableCell>
                    <TableCell className="text-xs">
                      {log.entityType}
                      {log.warehouseCode && <span className="ml-1 text-muted-foreground">· {log.warehouseCode}</span>}
                      {log.entityId && <span className="block font-mono text-[10px] text-muted-foreground">{log.entityId}</span>}
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-expanded={open === log.id}
                        aria-label={t('audit.details')}
                        onClick={() => setOpen(open === log.id ? null : log.id)}
                      >
                        {open === log.id ? <ChevronUp /> : <ChevronDown />}
                      </Button>
                    </TableCell>
                  </TableRow>
                  {open === log.id && (
                    <TableRow>
                      <TableCell colSpan={5} className="bg-muted/30">
                        <div className="flex flex-col gap-3 md:flex-row">
                          <ValuesBlock label={t('audit.before')} value={log.oldValues} />
                          <ValuesBlock label={t('audit.after')} value={log.newValues} />
                        </div>
                        <p className="mt-2 text-[11px] text-muted-foreground">
                          IP {log.ipAddress ?? '—'} · {t('common.requestId', { id: log.requestId ?? '—' })}
                        </p>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        )}

        <div className="flex items-center justify-between border-t p-3 text-sm text-muted-foreground">
          <span>{t('common.results', { count: logs.data?.meta.total ?? 0 })}</span>
          <div className="flex items-center gap-2">
            <span>{t('common.page', { page, total: Math.max(1, totalPages) })}</span>
            <Button variant="outline" size="icon" aria-label={t('common.previous')} disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
              <ChevronLeft />
            </Button>
            <Button variant="outline" size="icon" aria-label={t('common.next')} disabled={page >= totalPages} onClick={() => update({ page: String(page + 1) })}>
              <ChevronRight />
            </Button>
          </div>
        </div>
      </Card>
    </>
  );
}
