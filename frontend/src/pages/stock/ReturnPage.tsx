// File: frontend/src/pages/stock/ReturnPage.tsx
// /returns — take back goods that were issued. The user finds issued lines that are still out
// (GET /returns/returnable), picks lines of one employee, sets quantity / condition / slot and posts.
// Returns are costed at the issue cost; an asset returned DAMAGED or BROKEN comes back as DAMAGED.
import { useQueryClient } from '@tanstack/react-query';
import { CornerDownLeft, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ASSET_CONDITIONS, type AssetCondition } from '@/api/assets';
import { ApiError } from '@/api/client';
import { usePostReturn, useReturnable, type ReturnableItem } from '@/api/movements';
import { newIdempotencyKey, useWarehouseSlots } from '@/api/stock';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDate } from '@/lib/date';
import { formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { useAssetOnly, useOperableWarehouses, WarehouseSelect } from './StockComponents';
import { buildReturnBody, newReturnPick, validateReturnPicks, type ReturnPick } from './movement-form';
import { linesFromError, todayBangkok } from './stock-form';

function ReturnableList({ picked, onPick, requesterId }: { picked: Set<string>; onPick: (item: ReturnableItem) => void; requesterId: string | null }) {
  const { t, pick, locale } = useI18n();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const handle = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(handle);
  }, [text]);
  const list = useReturnable({ search: search || undefined, requesterId: requesterId ?? undefined });
  const rows = list.data ?? [];

  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle>{t('return.outstanding')}</CardTitle>
        <div className="relative sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label={t('return.search')} placeholder={t('return.search')} className="pl-9" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </CardHeader>
      {requesterId && <p className="px-6 pb-2 text-xs text-muted-foreground">{t('return.filteredToRequester')}</p>}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('stock.documentNo')}</TableHead>
              <TableHead>{t('stockOut.requester')}</TableHead>
              <TableHead>{t('product.product')}</TableHead>
              <TableHead>{t('stock.serialOrAsset')}</TableHead>
              <TableHead className="text-right">{t('return.stillOut')}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending && (
              <TableRow>
                <TableCell colSpan={6} className="text-sm text-muted-foreground">
                  {t('common.loading')}
                </TableCell>
              </TableRow>
            )}
            {!list.isPending && rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-sm text-muted-foreground">
                  {t('return.nothingOut')}
                </TableCell>
              </TableRow>
            )}
            {rows.map((r) => (
              <TableRow key={r.itemId} data-testid={`returnable-${r.itemId}`}>
                <TableCell>
                  <Link to={`/stock-transactions/${r.transactionId}`} className="font-mono text-xs text-navy-700 hover:underline">
                    {r.transactionNo}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(r.transactionDate, locale)} · {r.warehouseCode}
                  </p>
                </TableCell>
                <TableCell className="text-sm">{r.requesterName}</TableCell>
                <TableCell>
                  <p className="text-sm">{pick(r.productName, r.productNameTh)}</p>
                  <p className="font-mono text-xs text-muted-foreground">{r.sku}</p>
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {r.assetCode}
                  {r.serialNumber && <p className="text-muted-foreground">SN {r.serialNumber}</p>}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQty(r.remainingQuantity, locale)} <span className="text-xs text-muted-foreground">{r.unitCode}</span>
                </TableCell>
                <TableCell className="text-right">
                  <Button size="sm" variant="outline" disabled={picked.has(r.itemId)} onClick={() => onPick(r)} aria-label={t('return.pickLine', { no: r.transactionNo, sku: r.sku })}>
                    {picked.has(r.itemId) ? t('return.picked') : t('return.pick')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}

export function ReturnPage() {
  const { t, pick, locale } = useI18n();
  const assetOnly = useAssetOnly('stock.return.create');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const operable = useOperableWarehouses();
  const today = todayBangkok();
  const [key, setKey] = useState(newIdempotencyKey);
  const [header, setHeader] = useState({ warehouseId: operable.length === 1 ? operable[0].id : '', transactionDate: today, referenceDocNo: '', remarks: '' });
  const [picks, setPicks] = useState<ReturnPick[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ message: string; lines: number[] } | null>(null);
  const slots = useWarehouseSlots(header.warehouseId || undefined);
  const destinations = useMemo(() => (slots.data ?? []).filter((s) => s.isActive), [slots.data]);
  const post = usePostReturn();
  const requesterId = picks[0]?.item.requesterId ?? null;

  const update = (i: number, patch: Partial<ReturnPick>) => setPicks((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  const submit = async () => {
    setProblem(null);
    const all: Record<string, string> = Object.fromEntries(Object.entries(validateReturnPicks(picks)).map(([k, v]) => [k, t(v)]));
    if (!header.warehouseId) all.warehouseId = t('validation.required');
    setErrors(all);
    if (picks.length === 0) return setProblem({ message: t('return.pickSomething'), lines: [] });
    if (Object.keys(all).length) return;
    try {
      const doc = await post.mutateAsync({ body: buildReturnBody(header, picks), key });
      setKey(newIdempotencyKey());
      toast.success(t('return.posted', { no: doc.transactionNo }));
      navigate(`/stock-transactions/${doc.id}`);
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors());
        setProblem({ message: e.message, lines: linesFromError(e.code, e.details) });
        if (e.code === 'RETURN_EXCEEDS_ISSUED' || e.code === 'ASSET_NOT_RETURNABLE') void qc.invalidateQueries({ queryKey: ['stock', 'returnable'] });
      } else {
        setProblem({ message: String(e), lines: [] });
      }
    }
  };

  if (operable.length === 0) {
    return (
      <>
        <PageHeader title={t('return.title')} />
        <Alert variant="warning">{t('stock.noOperableWarehouse')}</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t('return.title')}
        description={assetOnly ? t('stock.assetOnlyHint') : t('return.subtitle')}
        actions={
          <Button variant="outline" asChild>
            <Link to="/stock-transactions?type=RETURN">{t('stock.documents')}</Link>
          </Button>
        }
      />
      <div className="space-y-4">
        <ReturnableList picked={new Set(picks.map((p) => p.item.itemId))} requesterId={requesterId} onPick={(item) => setPicks((ps) => [...ps, newReturnPick(item)])} />

        <Card>
          <CardHeader>
            <CardTitle>{t('stock.header')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <FormField id="warehouseId" label={t('return.toWarehouse')} required error={errors.warehouseId}>
              <WarehouseSelect
                id="warehouseId"
                label={t('return.toWarehouse')}
                operate
                value={header.warehouseId}
                onChange={(warehouseId) => {
                  setHeader((h) => ({ ...h, warehouseId }));
                  setPicks((ps) => ps.map((p) => ({ ...p, toLocationId: '' })));
                }}
              />
            </FormField>
            <FormField id="transactionDate" label={t('stock.documentDate')} error={errors.transactionDate}>
              <Input id="transactionDate" type="date" max={today} value={header.transactionDate} onChange={(e) => setHeader((h) => ({ ...h, transactionDate: e.target.value }))} />
            </FormField>
            <FormField id="requester" label={t('stockOut.requester')}>
              <Input id="requester" readOnly disabled value={picks[0]?.item.requesterName ?? t('return.fromPicks')} />
            </FormField>
            <FormField id="referenceDocNo" label={t('stock.referenceDocNo')} error={errors.referenceDocNo}>
              <Input id="referenceDocNo" maxLength={100} value={header.referenceDocNo} onChange={(e) => setHeader((h) => ({ ...h, referenceDocNo: e.target.value }))} />
            </FormField>
            <FormField id="remarks" label={t('stock.remarks')} className="md:col-span-2" error={errors.remarks}>
              <Textarea id="remarks" rows={2} maxLength={1000} value={header.remarks} onChange={(e) => setHeader((h) => ({ ...h, remarks: e.target.value }))} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('return.lines')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {problem && (
              <Alert variant="error" title={problem.message}>
                {problem.lines.length > 0 && t('stock.problemLines', { lines: problem.lines.map((i) => i + 1).join(', ') })}
              </Alert>
            )}
            {picks.length === 0 && <p className="text-sm text-muted-foreground">{t('return.pickHint')}</p>}
            {picks.map((p, i) => {
              const err = (field: string) => errors[`lines.${i}.${field}`];
              const serialized = p.item.trackingType === 'SERIALIZED';
              return (
                <div key={p.item.itemId} data-testid={`line-${i}`} className={cn('grid gap-3 rounded-md border p-3 lg:grid-cols-[2fr_0.8fr_1fr_1.4fr_auto]', problem?.lines.includes(i) && 'border-destructive bg-red-50/50')}>
                  <div className="text-sm">
                    <p className="font-medium">
                      {t('stock.line', { n: i + 1 })} · {pick(p.item.productName, p.item.productNameTh)}
                    </p>
                    <p className="font-mono text-xs text-muted-foreground">
                      {p.item.transactionNo} · {p.item.sku}
                      {p.item.assetCode ? ` · ${p.item.assetCode}` : ''}
                    </p>
                    <p className="text-xs text-muted-foreground">{t('return.stillOutQty', { qty: formatQty(p.item.remainingQuantity, locale), unit: p.item.unitCode })}</p>
                    {err('referenceItemId') && <p className="text-xs text-destructive">{err('referenceItemId')}</p>}
                  </div>
                  <FormField id={`qty-${p.item.itemId}`} label={t('stock.quantity')} error={err('quantity')}>
                    <Input id={`qty-${p.item.itemId}`} inputMode="decimal" value={p.quantity} disabled={serialized} onChange={(e) => update(i, { quantity: e.target.value })} />
                  </FormField>
                  <FormField id={`cond-${p.item.itemId}`} label={t('asset.condition')} error={err('condition')}>
                    <Select id={`cond-${p.item.itemId}`} value={p.condition} onChange={(e) => update(i, { condition: e.target.value as AssetCondition })}>
                      {ASSET_CONDITIONS.map((c) => (
                        <option key={c} value={c}>
                          {t(`condition.${c}`)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <FormField id={`to-${p.item.itemId}`} label={t('stockIn.toSlot')} error={err('toLocationId')}>
                    <Select id={`to-${p.item.itemId}`} value={p.toLocationId} onChange={(e) => update(i, { toLocationId: e.target.value })} disabled={!header.warehouseId}>
                      <option value="">{header.warehouseId ? t('stock.selectSlot') : t('stock.selectWarehouseFirst')}</option>
                      {destinations.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullCode}
                          {s.name ? ` · ${s.name}` : ''}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <div className="flex items-end">
                    <Button variant="ghost" size="icon" aria-label={t('stock.removeLine', { n: i + 1 })} onClick={() => setPicks((ps) => ps.filter((_, j) => j !== i))}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
          <CardFooter>
            <Button onClick={() => void submit()} disabled={post.isPending || picks.length === 0}>
              <CornerDownLeft />
              {post.isPending ? t('common.saving') : t('return.post')}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </>
  );
}
