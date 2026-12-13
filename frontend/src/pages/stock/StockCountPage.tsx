// File: frontend/src/pages/stock/StockCountPage.tsx
// /stock-counts/:id — one count: start (snapshot), count by scanning or typing, complete, reopen,
// post the variance as a COUNT_ADJUSTMENT document, or cancel. In a blind count the book quantities
// and variances stay hidden until the count is completed. The variance is counted - book, where book
// is the balance at the moment a line was counted, so movements during the count are not adjusted twice.
import { ArrowLeft, Ban, CheckCheck, ClipboardCheck, Play, RotateCcw, Save, ScanLine, Search, Send } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import {
  useCancelStockCount,
  useCountAction,
  usePostStockCount,
  useRecordCounts,
  useScanCount,
  useStockCount,
  useStockCountItems,
  type CountItemsParams,
  type PostCountResult,
  type StockCountDetail,
  type StockCountItem,
} from '@/api/movements';
import { ASSET_CONDITIONS, type AssetCondition } from '@/api/assets';
import { useWarehouseSlots } from '@/api/stock';
import { QrScannerDialog } from '@/components/qr/QrScanner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDateTime } from '@/lib/date';
import { toastError } from '@/lib/errors';
import { formatQty } from '@/lib/number';
import { parseScan } from '@/lib/qr';
import { cn } from '@/lib/utils';
import { CountStatusBadge } from './StockCountsPage';
import { canRecordCondition, changedCounts, countDraftErrors, countScanAction, inCountScope, varianceTone, type ConditionDrafts, type CountDrafts } from './movement-form';

const PAGE_SIZE = 50;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children || '—'}</dd>
    </div>
  );
}

function useActionError() {
  const { t } = useI18n();
  return (err: unknown) => {
    if (isApiError(err)) toast.error((err as Error).message);
    else toastError(err, (id) => t('common.requestId', { id }));
  };
}

// ------------------------------------------------------------------------------------------------- scan

function ScanPanel({ count }: { count: StockCountDetail }) {
  const { t, pick, locale } = useI18n();
  const slotsQuery = useWarehouseSlots(count.warehouseId);
  const slots = useMemo(() => (slotsQuery.data ?? []).filter((s) => s.isActive && inCountScope(s.fullCode, count.scopeLocationCode)), [slotsQuery.data, count.scopeLocationCode]);
  const [locationId, setLocationId] = useState('');
  const [code, setCode] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [mode, setMode] = useState<'ADD' | 'SET'>('ADD');
  const [scanning, setScanning] = useState(false);
  const [last, setLast] = useState<StockCountItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const scan = useScanCount(count.id);

  const handle = async (raw: string) => {
    setError(null);
    const action = countScanAction(parseScan(raw), count, slots);
    if (action.kind === 'error') return setError(t(`count.scanError.${action.reason}`));
    if (action.kind === 'location') {
      setLocationId(action.locationId);
      setCode('');
      toast.success(t('count.slotSelected', { code: slots.find((s) => s.id === action.locationId)?.fullCode ?? '' }));
      codeInput.current?.focus();
      return;
    }
    if (!locationId) return setError(t('count.scanSlotFirst'));
    try {
      const item = await scan.mutateAsync({ locationId, code: action.code, mode, quantity: quantity.trim() || undefined });
      setLast(item);
      setCode('');
      setScanning(false);
      codeInput.current?.focus();
    } catch (err) {
      if (isApiError(err)) setError((err as Error).message);
      else toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ScanLine className="size-4" />
          {t('count.scanTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">{t('count.scanHint')}</p>
        {error && <Alert variant="error">{error}</Alert>}
        <form
          className="grid gap-3 md:grid-cols-[1.4fr_2fr_0.7fr_0.9fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            void handle(code);
          }}
        >
          <FormField id="scan-slot" label={t('count.slot')}>
            <Select id="scan-slot" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">{t('stock.selectSlot')}</option>
              {slots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fullCode}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="scan-code" label={t('count.code')}>
            <div className="flex gap-1">
              <Input id="scan-code" ref={codeInput} autoComplete="off" placeholder={t('count.codePlaceholder')} value={code} onChange={(e) => setCode(e.target.value)} />
              <Button type="button" variant="outline" size="icon" aria-label={t('scan.button')} onClick={() => setScanning(true)}>
                <ScanLine />
              </Button>
            </div>
          </FormField>
          <FormField id="scan-qty" label={t('stock.quantity')}>
            <Input id="scan-qty" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </FormField>
          <FormField id="scan-mode" label={t('count.mode')}>
            <Select id="scan-mode" value={mode} onChange={(e) => setMode(e.target.value as 'ADD' | 'SET')}>
              <option value="ADD">{t('count.modeAdd')}</option>
              <option value="SET">{t('count.modeSet')}</option>
            </Select>
          </FormField>
          <div className="flex items-end">
            <Button type="submit" disabled={scan.isPending || !code.trim()}>
              {t('count.record')}
            </Button>
          </div>
        </form>
        {last && (
          <p className="text-sm" data-testid="last-scan">
            {t('count.lastScan', {
              code: last.assetCode ?? last.sku,
              name: pick(last.productName, last.productNameTh),
              qty: formatQty(last.countedQty, locale),
              slot: last.locationCode,
            })}
            {last.isUnexpected && (
              <Badge variant="warning" className="ml-2">
                {t('count.unexpected')}
              </Badge>
            )}
          </p>
        )}
        <QrScannerDialog open={scanning} onOpenChange={setScanning} onResult={(text) => void handle(text)} busy={scan.isPending} />
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ lines

/**
 * Asset lines: the condition seen by the counter (applied when the count is posted; damaged / broken moves the
 * asset to DAMAGED, a usable one back to IN_STOCK). Only for an asset counted as found (1).
 */
function ConditionCell({
  item,
  editable,
  enabled,
  draft,
  onChange,
}: {
  item: StockCountItem;
  editable: boolean;
  enabled: boolean;
  draft: AssetCondition | '' | undefined;
  onChange: (value: AssetCondition | '') => void;
}) {
  const { t } = useI18n();
  if (!item.assetId) return <span className="text-xs text-muted-foreground">—</span>;
  const register = item.assetCondition ? t(`condition.${item.assetCondition}`) : '—';
  if (!editable) {
    return (
      <span className="text-xs">
        {item.countedCondition ? t(`condition.${item.countedCondition}`) : t('count.conditionAsRegister', { condition: register })}
      </span>
    );
  }
  const value = enabled ? (draft ?? item.countedCondition ?? '') : '';
  return (
    <Select
      aria-label={t('count.conditionOf', { code: item.assetCode ?? item.sku })}
      className={cn('h-8 text-xs', draft !== undefined && 'bg-amber-50')}
      value={value}
      disabled={!enabled}
      title={enabled ? undefined : t('count.conditionNeedsFound')}
      onChange={(e) => onChange(e.target.value as AssetCondition | '')}
    >
      <option value="">{t('count.conditionAsRegister', { condition: register })}</option>
      {ASSET_CONDITIONS.map((c) => (
        <option key={c} value={c}>
          {t(`condition.${c}`)}
        </option>
      ))}
    </Select>
  );
}

function CountLines({ count }: { count: StockCountDetail }) {
  const { t, pick, locale } = useI18n();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState<CountItemsParams>({ page: 1, pageSize: PAGE_SIZE });
  const [drafts, setDrafts] = useState<CountDrafts>({});
  const [conditions, setConditions] = useState<ConditionDrafts>({});
  const items = useStockCountItems(count.id, query, count.status !== 'DRAFT');
  const record = useRecordCounts(count.id);
  const onError = useActionError();
  const rows = items.data?.data ?? [];
  const errors = countDraftErrors(drafts, rows);
  const changes = changedCounts(drafts, rows, conditions);
  const editable = count.actions.count;
  const showBook = count.actions.seeBook;

  useEffect(() => {
    const handle = setTimeout(() => setQuery((q) => ({ ...q, page: 1, search: search.trim() || undefined })), 250);
    return () => clearTimeout(handle);
  }, [search]);

  const save = async () => {
    if (Object.keys(errors).length || changes.length === 0) return;
    try {
      await record.mutateAsync(changes);
      setDrafts({});
      setConditions({});
      toast.success(t('count.saved', { count: changes.length }));
    } catch (err) {
      onError(err);
    }
  };

  if (count.status === 'DRAFT') {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">{t('count.notStarted')}</CardContent>
      </Card>
    );
  }

  const totalPages = items.data?.meta.totalPages ?? 1;
  return (
    <Card>
      <CardHeader className="gap-3 lg:flex-row lg:items-center lg:justify-between">
        <CardTitle>{t('count.lines')}</CardTitle>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label={t('count.searchLines')} placeholder={t('count.searchLines')} className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={!!query.uncounted} onChange={(e) => setQuery((q) => ({ ...q, page: 1, uncounted: e.target.checked || undefined }))} />
            {t('count.onlyUncounted')}
          </label>
          {showBook && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={!!query.hasVariance} onChange={(e) => setQuery((q) => ({ ...q, page: 1, hasVariance: e.target.checked || undefined }))} />
              {t('count.onlyVariance')}
            </label>
          )}
          {editable && (
            <Button size="sm" onClick={() => void save()} disabled={record.isPending || changes.length === 0 || Object.keys(errors).length > 0}>
              <Save />
              {record.isPending ? t('common.saving') : t('count.saveCounts', { count: changes.length })}
            </Button>
          )}
        </div>
      </CardHeader>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('count.slot')}</TableHead>
              <TableHead>{t('product.product')}</TableHead>
              <TableHead>{t('stock.serialOrAsset')}</TableHead>
              {showBook && <TableHead className="text-right">{t('count.snapshotQty')}</TableHead>}
              {showBook && <TableHead className="text-right">{t('count.bookQty')}</TableHead>}
              <TableHead className="w-36 text-right">{t('count.countedQty')}</TableHead>
              <TableHead className="w-40">{t('count.condition')}</TableHead>
              {showBook && <TableHead className="text-right">{t('count.variance')}</TableHead>}
              <TableHead>{t('count.countedBy')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.isPending && (
              <TableRow>
                <TableCell colSpan={9} className="text-sm text-muted-foreground">
                  {t('common.loading')}
                </TableCell>
              </TableRow>
            )}
            {!items.isPending && rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="text-sm text-muted-foreground">
                  {t('count.noLines')}
                </TableCell>
              </TableRow>
            )}
            {rows.map((i) => {
              const tone = varianceTone(i.varianceQty);
              const draft = drafts[i.id];
              return (
                <TableRow key={i.id} data-testid={`count-line-${i.sku}-${i.locationCode}`}>
                  <TableCell className="font-mono text-xs">{i.locationCode}</TableCell>
                  <TableCell>
                    <p className="text-sm">{pick(i.productName, i.productNameTh)}</p>
                    <p className="font-mono text-xs text-muted-foreground">
                      {i.sku}
                      {i.isUnexpected && (
                        <Badge variant="warning" className="ml-2">
                          {t('count.unexpected')}
                        </Badge>
                      )}
                    </p>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {i.assetCode}
                    {i.serialNumber && <p className="text-muted-foreground">SN {i.serialNumber}</p>}
                  </TableCell>
                  {showBook && <TableCell className="text-right tabular-nums">{formatQty(i.systemQty, locale)}</TableCell>}
                  {showBook && <TableCell className="text-right tabular-nums">{formatQty(i.bookQty, locale)}</TableCell>}
                  <TableCell className="text-right">
                    {editable ? (
                      <div>
                        <Input
                          aria-label={t('count.countedOf', { sku: i.sku, slot: i.locationCode })}
                          inputMode="decimal"
                          className={cn('h-8 text-right', errors[i.id] && 'border-destructive', draft !== undefined && 'bg-amber-50')}
                          value={draft ?? i.countedQty ?? ''}
                          placeholder="—"
                          onChange={(e) => setDrafts((d) => ({ ...d, [i.id]: e.target.value }))}
                        />
                        {errors[i.id] && <p className="text-xs text-destructive">{t(errors[i.id])}</p>}
                      </div>
                    ) : (
                      <span className="tabular-nums">{formatQty(i.countedQty, locale)}</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <ConditionCell
                      item={i}
                      editable={editable}
                      enabled={canRecordCondition(drafts, i)}
                      draft={conditions[i.id]}
                      onChange={(value) => setConditions((c) => ({ ...c, [i.id]: value }))}
                    />
                  </TableCell>
                  {showBook && (
                    <TableCell className={cn('text-right tabular-nums', tone === 'short' && 'text-destructive', tone === 'over' && 'text-success')}>
                      {i.varianceQty === null ? '—' : formatQty(i.varianceQty, locale)}
                    </TableCell>
                  )}
                  <TableCell className="text-xs">
                    {i.countedByName}
                    {i.countedAt && <span className="block text-muted-foreground">{formatDateTime(i.countedAt, locale)}</span>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t p-3 text-sm">
          <Button variant="outline" size="sm" disabled={(query.page ?? 1) <= 1} onClick={() => setQuery((q) => ({ ...q, page: (q.page ?? 1) - 1 }))}>
            {t('common.previous')}
          </Button>
          <span className="tabular-nums">
            {query.page ?? 1} / {totalPages}
          </span>
          <Button variant="outline" size="sm" disabled={(query.page ?? 1) >= totalPages} onClick={() => setQuery((q) => ({ ...q, page: (q.page ?? 1) + 1 }))}>
            {t('common.next')}
          </Button>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------- dialogs

function CancelCountDialog({ count, open, onOpenChange }: { count: StockCountDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const cancel = useCancelStockCount(count.id);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 3) return setError(t('asset.minChars', { count: 3 }));
    try {
      await cancel.mutateAsync(reason.trim());
      toast.success(t('count.cancelled', { no: count.countNo }));
      onOpenChange(false);
    } catch (err) {
      if (isApiError(err)) setError((err as Error).message);
      else toastError(err, (id) => t('common.requestId', { id }));
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('count.cancelTitle', { no: count.countNo })} closeLabel={t('common.close')} className="max-w-lg">
        <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
          {error && <Alert variant="error">{error}</Alert>}
          <FormField id="cancel-reason" label={t('asset.reason')} required>
            <Textarea id="cancel-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.close')}
            </Button>
            <Button type="submit" variant="destructive" disabled={cancel.isPending}>
              {cancel.isPending ? t('common.saving') : t('count.cancel')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PostResult({ result }: { result: PostCountResult }) {
  const { t } = useI18n();
  return (
    <Alert variant="info" title={t('count.postedTitle')}>
      <p>
        {result.transactionId ? (
          <>
            {t('count.postedWith', { lines: result.adjustedLines })}{' '}
            <Link to={`/stock-transactions/${result.transactionId}`} className="font-mono font-medium underline">
              {result.transactionNo}
            </Link>
          </>
        ) : (
          t('count.postedNoVariance')
        )}
      </p>
      {result.conditionChanges > 0 && <p data-testid="count-condition-changes">{t('count.postedConditions', { count: result.conditionChanges })}</p>}
      {result.notes.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs">
          {result.notes.map((n, i) => (
            <li key={`${n.itemId}-${i}`}>{t(`count.note.${n.reason ?? 'OTHER'}` as 'count.note.OTHER')}</li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

// ------------------------------------------------------------------------------------------------- page

export function StockCountPage() {
  const { id = '' } = useParams();
  const { t, locale } = useI18n();
  const count = useStockCount(id);
  const action = useCountAction(id);
  const post = usePostStockCount(id);
  const onError = useActionError();
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<PostCountResult | null>(null);

  if (count.isPending) return <Skeleton className="h-64" />;
  if (count.error || !count.data) return <Alert variant="error">{count.error?.message ?? t('common.notFound')}</Alert>;
  const c = count.data;
  const a = c.actions;

  const run = async (name: 'start' | 'complete' | 'reopen') => {
    try {
      await action.mutateAsync(name);
      toast.success(t(`count.done.${name}`));
    } catch (err) {
      onError(err);
    }
  };

  const doPost = async () => {
    if (!window.confirm(t('count.confirmPost', { no: c.countNo }))) return;
    try {
      const res = await post.mutateAsync();
      setResult(res);
    } catch (err) {
      onError(err);
    }
  };

  const busy = action.isPending || post.isPending;
  return (
    <>
      <Link to="/stock-counts" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('count.title')}
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <ClipboardCheck className="size-5 text-navy-600" />
            <span className="font-mono">{c.countNo}</span>
            <CountStatusBadge status={c.status} />
            {c.isBlind && <Badge variant="muted">{t('count.blindShort')}</Badge>}
          </span>
        }
        description={`${c.warehouseCode} · ${c.scopeLocationCode ?? t('count.wholeWarehouse')}`}
        actions={
          <>
            {a.start && (
              <Button onClick={() => void run('start')} disabled={busy}>
                <Play />
                {t('count.start')}
              </Button>
            )}
            {a.complete && (
              <Button onClick={() => void run('complete')} disabled={busy}>
                <CheckCheck />
                {t('count.complete')}
              </Button>
            )}
            {a.reopen && (
              <Button variant="outline" onClick={() => void run('reopen')} disabled={busy}>
                <RotateCcw />
                {t('count.reopen')}
              </Button>
            )}
            {a.post && (
              <Button onClick={() => void doPost()} disabled={busy}>
                <Send />
                {post.isPending ? t('common.saving') : t('count.post')}
              </Button>
            )}
            {a.cancel && (
              <Button variant="outline" onClick={() => setCancelling(true)} disabled={busy}>
                <Ban />
                {t('count.cancel')}
              </Button>
            )}
          </>
        }
      />
      <div className="space-y-4">
        {result && <PostResult result={result} />}
        <Card>
          <CardContent className="pt-5">
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label={t('count.progress')}>
                {c.summary.countedLines} / {c.summary.totalLines}
              </Field>
              <Field label={t('count.varianceLinesLabel')}>{c.summary.varianceLines === null ? t('count.hiddenUntilComplete') : c.summary.varianceLines}</Field>
              <Field label={t('count.snapshotAt')}>{c.snapshotAt && formatDateTime(c.snapshotAt, locale)}</Field>
              <Field label={t('stock.createdBy')}>
                {c.createdByName} · {formatDateTime(c.createdAt, locale)}
              </Field>
              <Field label={t('count.completedBy')}>{c.completedAt && `${c.completedByName} · ${formatDateTime(c.completedAt, locale)}`}</Field>
              <Field label={t('count.postedBy')}>
                {c.postedAt && `${c.postedByName} · ${formatDateTime(c.postedAt, locale)}`}
                {c.adjustmentTransactionId && (
                  <Link to={`/stock-transactions/${c.adjustmentTransactionId}`} className="ml-1 font-mono text-navy-700 hover:underline">
                    {c.adjustmentTransactionNo}
                  </Link>
                )}
              </Field>
              <Field label={t('stock.remarks')}>{c.cancelReason ? `${t('countStatus.CANCELLED')}: ${c.cancelReason}` : c.remarks}</Field>
            </dl>
          </CardContent>
        </Card>
        {c.status === 'COMPLETED' && !a.post && <Alert variant="info">{t('count.waitingForPost')}</Alert>}
        {a.count && <ScanPanel count={c} />}
        <CountLines key={c.status} count={c} />
      </div>
      {cancelling && <CancelCountDialog count={c} open={cancelling} onOpenChange={setCancelling} />}
    </>
  );
}
