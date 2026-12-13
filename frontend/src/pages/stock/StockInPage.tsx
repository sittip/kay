// File: frontend/src/pages/stock/StockInPage.tsx
// /stock-in — receive goods into slots. One Idempotency-Key per form: a double click or a retry
// after a network error can never post the receipt twice.
import { ArrowDownToLine, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useSuppliers } from '@/api/catalog';
import { ApiError } from '@/api/client';
import { newIdempotencyKey, usePostStockIn, useWarehouseSlots } from '@/api/stock';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField, Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { ProductPicker, useOperableWarehouses, WarehouseSelect } from './StockComponents';
import { buildStockInBody, emptyInLine, linesFromError, parseSerials, todayBangkok, validateInLines, type InLine } from './stock-form';

const BACKDATE_DAYS = 7;

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function StockInPage() {
  const { t, pick, locale } = useI18n();
  const { can } = useAuth();
  const navigate = useNavigate();
  const operable = useOperableWarehouses();
  const today = todayBangkok();
  const [key, setKey] = useState(newIdempotencyKey);
  const [header, setHeader] = useState({
    warehouseId: operable.length === 1 ? operable[0].id : '',
    transactionDate: today,
    supplierId: '',
    referenceDocNo: '',
    remarks: '',
  });
  const [lines, setLines] = useState<InLine[]>([emptyInLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ message: string; lines: number[] } | null>(null);
  const slots = useWarehouseSlots(header.warehouseId || undefined);
  const suppliers = useSuppliers({ page: 1, pageSize: 100, isActive: true, sort: 'name:asc' }, can('master.read'));
  const post = usePostStockIn();

  const activeSlots = useMemo(() => (slots.data ?? []).filter((s) => s.isActive), [slots.data]);
  const totals = useMemo(() => {
    let qty = 0;
    for (const l of lines) {
      const q = Number(l.quantity);
      if (Number.isFinite(q)) qty += q;
    }
    return { qty };
  }, [lines]);

  const setLine = (i: number, patch: Partial<InLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const err = (i: number, field: string) => errors[`lines.${i}.${field}`];

  const submit = async () => {
    setProblem(null);
    const headerErrors: Record<string, string> = {};
    if (!header.warehouseId) headerErrors.warehouseId = t('validation.required');
    const lineErrors = Object.fromEntries(Object.entries(validateInLines(lines)).map(([k, v]) => [k, t(v)]));
    const all = { ...headerErrors, ...lineErrors };
    setErrors(all);
    if (Object.keys(all).length) return;
    try {
      const doc = await post.mutateAsync({ body: buildStockInBody(header, lines), key });
      setKey(newIdempotencyKey());
      for (const w of doc.warnings) toast.warning(w.message);
      toast.success(t('stockIn.posted', { no: doc.transactionNo }));
      navigate(`/stock-transactions/${doc.id}`);
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors());
        setProblem({ message: e.message, lines: linesFromError(e.code, e.details) });
      } else {
        setProblem({ message: String(e), lines: [] });
      }
    }
  };

  if (operable.length === 0) {
    return (
      <>
        <PageHeader title={t('stockIn.title')} />
        <Alert variant="warning">{t('stock.noOperableWarehouse')}</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t('stockIn.title')}
        description={t('stockIn.subtitle')}
        actions={
          <Button variant="outline" asChild>
            <Link to="/stock-transactions?type=STOCK_IN">{t('stock.documents')}</Link>
          </Button>
        }
      />
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('stock.header')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <FormField id="warehouseId" label={t('stock.warehouse')} required error={errors.warehouseId}>
              <WarehouseSelect
                id="warehouseId"
                operate
                value={header.warehouseId}
                onChange={(warehouseId) => {
                  setHeader((h) => ({ ...h, warehouseId }));
                  setLines((ls) => ls.map((l) => ({ ...l, toLocationId: '' })));
                }}
              />
            </FormField>
            <FormField id="transactionDate" label={t('stock.documentDate')} hint={t('stock.backdateHint', { days: BACKDATE_DAYS })} error={errors.transactionDate}>
              <Input
                id="transactionDate"
                type="date"
                max={today}
                min={addDays(today, -BACKDATE_DAYS)}
                value={header.transactionDate}
                onChange={(e) => setHeader((h) => ({ ...h, transactionDate: e.target.value }))}
              />
            </FormField>
            <FormField id="supplierId" label={t('stockIn.supplier')} error={errors.supplierId}>
              <Select id="supplierId" value={header.supplierId} onChange={(e) => setHeader((h) => ({ ...h, supplierId: e.target.value }))}>
                <option value="">{t('common.none')}</option>
                {suppliers.data?.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="referenceDocNo" label={t('stock.referenceDocNo')} hint={t('stockIn.referenceHint')} error={errors.referenceDocNo}>
              <Input id="referenceDocNo" maxLength={100} value={header.referenceDocNo} onChange={(e) => setHeader((h) => ({ ...h, referenceDocNo: e.target.value }))} />
            </FormField>
            <FormField id="remarks" label={t('stock.remarks')} className="md:col-span-2" error={errors.remarks}>
              <Textarea id="remarks" rows={2} maxLength={1000} value={header.remarks} onChange={(e) => setHeader((h) => ({ ...h, remarks: e.target.value }))} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{t('stock.lines')}</CardTitle>
            <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, emptyInLine()])}>
              <Plus />
              {t('stock.addLine')}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {problem && (
              <Alert variant="error" title={problem.message}>
                {problem.lines.length > 0 && t('stock.problemLines', { lines: problem.lines.map((i) => i + 1).join(', ') })}
              </Alert>
            )}
            {lines.map((line, i) => {
              const serialized = line.product?.trackingType === 'SERIALIZED';
              const serialCount = parseSerials(line.serials).length;
              return (
                <div
                  key={line.uid}
                  data-testid={`line-${i}`}
                  className={cn('grid gap-3 rounded-md border p-3 lg:grid-cols-[2fr_1.4fr_0.9fr_auto]', problem?.lines.includes(i) && 'border-destructive bg-red-50/50')}
                >
                  <div className="space-y-1">
                    <Label>
                      {t('stock.line', { n: i + 1 })} · {t('product.product')}
                    </Label>
                    <ProductPicker
                      label={t('stock.productOfLine', { n: i + 1 })}
                      value={line.product}
                      invalid={!!err(i, 'productId')}
                      onChange={(product) => setLine(i, { product, serials: '' })}
                    />
                    {err(i, 'productId') && <p className="text-xs text-destructive">{err(i, 'productId')}</p>}
                  </div>
                  <FormField id={`to-${line.uid}`} label={t('stockIn.toSlot')} error={err(i, 'toLocationId')}>
                    <Select id={`to-${line.uid}`} value={line.toLocationId} onChange={(e) => setLine(i, { toLocationId: e.target.value })} disabled={!header.warehouseId}>
                      <option value="">{header.warehouseId ? t('stock.selectSlot') : t('stock.selectWarehouseFirst')}</option>
                      {activeSlots.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullCode}
                          {s.name ? ` · ${s.name}` : ''}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <FormField id={`qty-${line.uid}`} label={line.product ? `${t('stock.quantity')} (${pick(line.product.unitName, line.product.unitNameTh)})` : t('stock.quantity')} error={err(i, 'quantity')}>
                    <Input id={`qty-${line.uid}`} inputMode="decimal" value={line.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                  </FormField>
                  <div className="flex items-end">
                    <Button variant="ghost" size="icon" aria-label={t('stock.removeLine', { n: i + 1 })} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                      <Trash2 />
                    </Button>
                  </div>
                  {serialized && (
                    <>
                      <FormField
                        id={`sn-${line.uid}`}
                        label={t('stockIn.serials')}
                        hint={t('stockIn.serialsHint', { count: serialCount, quantity: line.quantity || '0' })}
                        error={err(i, 'serialNumbers')}
                        className="lg:col-span-2"
                      >
                        <Textarea id={`sn-${line.uid}`} rows={3} className="font-mono" value={line.serials} onChange={(e) => setLine(i, { serials: e.target.value })} />
                      </FormField>
                    </>
                  )}
                  <details className="lg:col-span-4" open={!!(err(i, 'lotNo') || err(i, 'warrantyEnd') || err(i, 'warrantyStart'))}>
                    <summary className="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">{t('lot.detailsOptional')}</summary>
                    <div className="mt-3 grid gap-3 md:grid-cols-3">
                      <FormField id={`lot-${line.uid}`} label={t('lot.lotNo')} hint={t('lot.lotNoHint')} error={err(i, 'lotNo')}>
                        <Input id={`lot-${line.uid}`} maxLength={60} value={line.lotNo} onChange={(e) => setLine(i, { lotNo: e.target.value })} />
                      </FormField>
                      <FormField id={`brand-${line.uid}`} label={t('lot.brand')} hint={t('lot.fromProductHint')} error={err(i, 'brand')}>
                        <Input id={`brand-${line.uid}`} maxLength={100} value={line.brand} onChange={(e) => setLine(i, { brand: e.target.value })} />
                      </FormField>
                      <FormField id={`model-${line.uid}`} label={t('lot.model')} hint={t('lot.fromProductHint')} error={err(i, 'model')}>
                        <Input id={`model-${line.uid}`} maxLength={100} value={line.model} onChange={(e) => setLine(i, { model: e.target.value })} />
                      </FormField>
                      <FormField id={`ws-${line.uid}`} label={t('lot.warrantyStart')} hint={t('lot.warrantyStartHint')} error={err(i, 'warrantyStart')}>
                        <Input id={`ws-${line.uid}`} type="date" value={line.warrantyStart} onChange={(e) => setLine(i, { warrantyStart: e.target.value })} />
                      </FormField>
                      <FormField id={`wr-${line.uid}`} label={t('stockIn.warrantyEnd')} hint={t('stockIn.warrantyHint')} error={err(i, 'warrantyEnd')}>
                        <Input id={`wr-${line.uid}`} type="date" min={line.warrantyStart || undefined} value={line.warrantyEnd} onChange={(e) => setLine(i, { warrantyEnd: e.target.value })} />
                      </FormField>
                      <FormField id={`spec-${line.uid}`} label={t('lot.specification')} error={err(i, 'specification')}>
                        <Textarea id={`spec-${line.uid}`} rows={1} maxLength={1000} value={line.specification} onChange={(e) => setLine(i, { specification: e.target.value })} />
                      </FormField>
                    </div>
                  </details>
                </div>
              );
            })}
          </CardContent>
          <CardFooter className="justify-between">
            <p className="text-sm text-muted-foreground">
              {t('stock.totalQuantity')}: <span className="font-medium text-foreground tabular-nums">{formatQty(totals.qty, locale)}</span>
            </p>
            <Button onClick={() => void submit()} disabled={post.isPending}>
              <ArrowDownToLine />
              {post.isPending ? t('common.saving') : t('stockIn.post')}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </>
  );
}
