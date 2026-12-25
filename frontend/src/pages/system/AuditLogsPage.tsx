// File: frontend/src/pages/system/AuditLogsPage.tsx
// Read-only audit trail (audit.read): who did what, when, with the values before and after.
// Tab "sign-ins" (?view=signins) lists AUTH.SIGN_IN entries: one per Supabase session, with method, IP and device.
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search, X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { type AuditLog, useAuditFacets, useAuditLogs } from '@/api/system';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { describeUserAgent } from '@/lib/user-agent';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 25;
const SIGN_IN = 'AUTH.SIGN_IN';
const KNOWN_METHODS = ['password', 'otp', 'magiclink', 'oauth', 'sso/saml', 'totp', 'recovery', 'invite'];

function signInOf(log: AuditLog): { method: string | null; signedInAt: string } {
  const v = (log.newValues ?? {}) as Record<string, unknown>;
  return {
    method: typeof v.method === 'string' ? v.method : null,
    signedInAt: typeof v.signedInAt === 'string' ? v.signedInAt : log.occurredAt,
  };
}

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
  const signIns = params.get('view') === 'signins';
  const actorId = params.get('actorId') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = params.get('search') ?? '';
  const action = signIns ? SIGN_IN : (params.get('action') ?? '');
  const entityType = params.get('entityType') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const [searchInput, setSearchInput] = useState(search);
  const [open, setOpen] = useState<string | null>(null);

  // Two quick changes (e.g. both dates) must build on each other: the router's search params only catch up
  // after the navigation, so the latest requested params are kept here.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    latest.current = next;
    setParams(next, { replace: true });
  };

  useEffect(() => {
    const handle = setTimeout(() => {
      if (window.location.pathname !== pathname) return;
      if (searchInput.trim() !== (latest.current.get('search') ?? '')) update({ search: searchInput.trim() });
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
    entityType: signIns ? undefined : entityType || undefined,
    actorId: actorId || undefined,
    from: from || undefined,
    to: rangeInvalid ? undefined : to || undefined,
  });
  const totalPages = logs.data?.meta.totalPages ?? 1;

  return (
    <>
      <PageHeader title={t('audit.title')} description={t('audit.subtitle')} />
      <div role="tablist" aria-label={t('audit.title')} className="mb-3 inline-flex rounded-lg border bg-card p-1">
        {(['all', 'signins'] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={(v === 'signins') === signIns}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              (v === 'signins') === signIns ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
            )}
            onClick={() => update({ view: v === 'signins' ? 'signins' : '', action: '', entityType: '', actorId: '' })}
          >
            {t(v === 'signins' ? 'audit.tabSignIns' : 'audit.tabAll')}
          </button>
        ))}
      </div>
      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-2 xl:grid-cols-6">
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
          {signIns ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground xl:col-span-2">
              {actorId ? (
                <>
                  <span>{t('audit.oneUser')}</span>
                  <Button variant="ghost" size="sm" onClick={() => update({ actorId: '' })}>
                    <X />
                    {t('audit.allUsers')}
                  </Button>
                </>
              ) : (
                <span>{t('audit.signInsHint')}</span>
              )}
            </div>
          ) : (
            <>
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
            </>
          )}
          <div className="flex min-w-0 gap-2 xl:col-span-2">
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
        ) : signIns ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('audit.signedInAt')}</TableHead>
                <TableHead>{t('audit.user')}</TableHead>
                <TableHead>{t('audit.method')}</TableHead>
                <TableHead>{t('audit.ip')}</TableHead>
                <TableHead>{t('audit.device')}</TableHead>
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
                    {t('audit.signInsEmpty')}
                  </TableCell>
                </TableRow>
              )}
              {logs.data?.data.map((log) => {
                const signIn = signInOf(log);
                return (
                  <TableRow key={log.id} data-testid="sign-in-row">
                    <TableCell className="whitespace-nowrap text-xs">{dateTime(signIn.signedInAt)}</TableCell>
                    <TableCell>
                      <p className="text-sm">{log.actorName ?? '—'}</p>
                      <p className="text-xs text-muted-foreground">{log.actorEmail ?? ''}</p>
                    </TableCell>
                    <TableCell className="text-xs">
                      {signIn.method ? (KNOWN_METHODS.includes(signIn.method) ? t(`audit.signInMethod.${signIn.method}` as MessageKey) : signIn.method) : '—'}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{log.ipAddress ?? '—'}</TableCell>
                    <TableCell className="text-xs" title={log.userAgent ?? undefined}>
                      {describeUserAgent(log.userAgent) ?? '—'}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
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
