// File: frontend/src/pages/stock/StockOutPage.tsx
// /stock-out — issue goods to an employee. Quantity lines pick a slot (showing what is on hand),
// serialized lines pick an IN_STOCK asset. Employees with stock.out.self issue to themselves only.
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpFromLine, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { LotSelect } from './LotSelect';
import { newIdempotencyKey, stockKeys, useAvailability, usePostStockOut, useRequesters, type Availability } from '@/api/stock';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField, Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { ProductPicker, useAssetOnly, useOperableWarehouses, WarehouseSelect } from './StockComponents';
import { buildStockOutBody, emptyOutLine, linesFromError, todayBangkok, validateOutLines, type OutLine } from './stock-form';

function RequesterPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { t, pick } = useI18n();
  const { me } = useAuth();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const handle = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(handle);
  }, [text]);
  const requesters = useRequesters(search, true);
  const options = requesters.data ?? [];
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Input aria-label={t('stockOut.findRequester')} placeholder={t('stockOut.findRequester')} value={text} onChange={(e) => setText(e.target.value)} />
      <Select id="requesterId" aria-label={t('stockOut.requester')} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('stockOut.myself', { name: pick(me?.fullName, me?.fullNameTh) })}</option>
        {options
          .filter((u) => u.id !== me?.id)
          .map((u) => (
            <option key={u.id} value={u.id}>
              {pick(u.fullName, u.fullNameTh)}
              {u.employeeCode ? ` (${u.employeeCode})` : ''}
              {u.departmentName ? ` · ${pick(u.departmentName, u.departmentNameTh)}` : ''}
            </option>
          ))}
      </Select>
    </div>
  );
}

function OutLineRow({
  index,
  line,
  warehouseId,
  errors,
  highlighted,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  line: OutLine;
  warehouseId: string;
  errors: Record<string, string>;
  highlighted: boolean;
  canRemove: boolean;
  onChange: (patch: Partial<OutLine>) => void;
  onRemove: () => void;
}) {
  const { t, pick, locale } = useI18n();
  const availability = useAvailability(line.product?.id, warehouseId || undefined);
  const err = (field: string) => errors[`lines.${index}.${field}`];
  const serialized = line.product?.trackingType === 'SERIALIZED';
  const assetOnly = useAssetOnly('stock.out.create');
  const data = availability.data;

  return (
    <div data-testid={`line-${index}`} className={cn('grid gap-3 rounded-md border p-3 lg:grid-cols-[2fr_1.6fr_0.8fr_auto]', highlighted && 'border-destructive bg-red-50/50')}>
      <div className="space-y-1">
        <Label>
          {t('stock.line', { n: index + 1 })} · {t('product.product')}
        </Label>
        <ProductPicker
          label={t('stock.productOfLine', { n: index + 1 })}
          value={line.product}
          serializedOnly={assetOnly}
          invalid={!!err('productId')}
          onChange={(product) => onChange({ product, fromLocationId: '', assetId: '', lotId: '', quantity: product?.trackingType === 'SERIALIZED' ? '1' : '' })}
        />
        {err('productId') && <p className="text-xs text-destructive">{err('productId')}</p>}
        {data && (
          <p className="text-xs text-muted-foreground">
            {t('stockOut.onHandInWarehouse', { qty: formatQty(data.totalQuantity, locale), unit: pick(line.product?.unitName, line.product?.unitNameTh) })}
          </p>
        )}
      </div>
      {serialized ? (
        <>
          <FormField id={`asset-${line.uid}`} label={t('stockOut.asset')} error={err('assetId')}>
            <Select id={`asset-${line.uid}`} value={line.assetId} onChange={(e) => onChange({ assetId: e.target.value })} disabled={!data}>
              <option value="">{data && data.assets.length === 0 ? t('stockOut.noAssets') : t('stockOut.selectAsset')}</option>
              {data?.assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.assetCode} · SN {a.serialNumber} · {a.locationCode}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id={`ret-${line.uid}`} label={t('stockOut.expectedReturn')} error={err('expectedReturnAt')}>
            <Input id={`ret-${line.uid}`} type="date" value={line.expectedReturnAt} onChange={(e) => onChange({ expectedReturnAt: e.target.value })} />
          </FormField>
        </>
      ) : (
        <>
          <FormField id={`from-${line.uid}`} label={t('stockOut.fromSlot')} error={err('fromLocationId')}>
            <Select id={`from-${line.uid}`} value={line.fromLocationId} onChange={(e) => onChange({ fromLocationId: e.target.value, lotId: '' })} disabled={!data}>
              <option value="">{data && data.slots.length === 0 ? t('stockOut.noStock') : t('stock.selectSlot')}</option>
              {data?.slots.map((s) => (
                <option key={s.locationId} value={s.locationId}>
                  {s.locationCode} — {t('stockOut.available', { qty: formatQty(s.quantity, locale) })}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id={`qty-${line.uid}`} label={t('stock.quantity')} error={err('quantity')}>
            <Input id={`qty-${line.uid}`} inputMode="decimal" value={line.quantity} onChange={(e) => onChange({ quantity: e.target.value })} />
          </FormField>
        </>
      )}
      <div className="flex items-end">
        <Button variant="ghost" size="icon" aria-label={t('stock.removeLine', { n: index + 1 })} disabled={!canRemove} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      {!serialized && line.product && line.fromLocationId && warehouseId && (
        <LotSelect
          id={`lot-${line.uid}`}
          className="lg:col-span-2 lg:col-start-2"
          productId={line.product.id}
          warehouseId={warehouseId}
          locationId={line.fromLocationId}
          value={line.lotId}
          onChange={(lotId) => onChange({ lotId })}
          error={err('lotId')}
        />
      )}
    </div>
  );
}

export function StockOutPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const operable = useOperableWarehouses();
  const fullIssuer = can('stock.out.create', 'asset.issue');
  const assetOnly = useAssetOnly('stock.out.create');
  const today = todayBangkok();
  const [key, setKey] = useState(newIdempotencyKey);
  const [header, setHeader] = useState({
    warehouseId: operable.length === 1 ? operable[0].id : '',
    transactionDate: today,
    requesterId: '',
    purpose: '',
    referenceDocNo: '',
    remarks: '',
  });
  const [lines, setLines] = useState<OutLine[]>([emptyOutLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ message: string; lines: number[] } | null>(null);
  const post = usePostStockOut();

  const submit = async () => {
    setProblem(null);
    const slots = new Map<string, string>();
    for (const line of lines) {
      if (!line.product || !header.warehouseId) continue;
      const data = qc.getQueryData<Availability>(stockKeys.availability(line.product.id, header.warehouseId, 'issue'));
      for (const s of data?.slots ?? []) slots.set(`${line.product.id}:${s.locationId}`, s.quantity);
    }
    const all: Record<string, string> = Object.fromEntries(Object.entries(validateOutLines(lines, { slots })).map(([k, v]) => [k, t(v)]));
    if (!header.warehouseId) all.warehouseId = t('validation.required');
    if (!header.purpose.trim()) all.purpose = t('validation.required');
    setErrors(all);
    if (Object.keys(all).length) return;
    try {
      const doc = await post.mutateAsync({ body: buildStockOutBody(header, lines), key });
      setKey(newIdempotencyKey());
      toast.success(t('stockOut.posted', { no: doc.transactionNo }));
      navigate(`/stock-transactions/${doc.id}`);
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors());
        setProblem({ message: e.message, lines: linesFromError(e.code, e.details) });
        // Someone else may have issued in the meantime: show the current stock.
        if (e.code === 'INSUFFICIENT_STOCK' || e.code === 'ASSET_NOT_AVAILABLE') void qc.invalidateQueries({ queryKey: ['stock', 'availability'] });
      } else {
        setProblem({ message: String(e), lines: [] });
      }
    }
  };

  if (operable.length === 0) {
    return (
      <>
        <PageHeader title={t('stockOut.title')} />
        <Alert variant="warning">{t('stock.noOperableWarehouse')}</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t('stockOut.title')}
        description={assetOnly ? t('stock.assetOnlyHint') : fullIssuer ? t('stockOut.subtitle') : t('stockOut.subtitleSelf')}
        actions={
          <Button variant="outline" asChild>
            <Link to="/stock-transactions?type=STOCK_OUT">{t('stock.documents')}</Link>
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
                  setLines((ls) => ls.map((l) => ({ ...l, fromLocationId: '', assetId: '', lotId: '' })));
                }}
              />
            </FormField>
            <FormField id="transactionDate" label={t('stock.documentDate')} error={errors.transactionDate}>
              <Input id="transactionDate" type="date" max={today} value={header.transactionDate} onChange={(e) => setHeader((h) => ({ ...h, transactionDate: e.target.value }))} />
            </FormField>
            <FormField id="requesterId" label={t('stockOut.requester')} error={errors.requesterId} className={fullIssuer ? 'md:col-span-2 xl:col-span-1' : undefined}>
              {fullIssuer ? (
                <RequesterPicker value={header.requesterId} onChange={(requesterId) => setHeader((h) => ({ ...h, requesterId }))} />
              ) : (
                <Input id="requesterId" value={t('stockOut.selfOnly')} readOnly disabled />
              )}
            </FormField>
            <FormField id="purpose" label={t('stockOut.purpose')} required error={errors.purpose} className="md:col-span-2">
              <Input id="purpose" maxLength={500} value={header.purpose} onChange={(e) => setHeader((h) => ({ ...h, purpose: e.target.value }))} />
            </FormField>
            <FormField id="referenceDocNo" label={t('stock.referenceDocNo')} error={errors.referenceDocNo}>
              <Input id="referenceDocNo" maxLength={100} value={header.referenceDocNo} onChange={(e) => setHeader((h) => ({ ...h, referenceDocNo: e.target.value }))} />
            </FormField>
            <FormField id="remarks" label={t('stock.remarks')} className="md:col-span-2 xl:col-span-3" error={errors.remarks}>
              <Textarea id="remarks" rows={2} maxLength={1000} value={header.remarks} onChange={(e) => setHeader((h) => ({ ...h, remarks: e.target.value }))} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{t('stock.lines')}</CardTitle>
            <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, emptyOutLine()])}>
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
            {lines.map((line, i) => (
              <OutLineRow
                key={line.uid}
                index={i}
                line={line}
                warehouseId={header.warehouseId}
                errors={errors}
                highlighted={!!problem?.lines.includes(i)}
                canRemove={lines.length > 1}
                onChange={(patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))}
                onRemove={() => setLines((ls) => ls.filter((_, j) => j !== i))}
              />
            ))}
          </CardContent>
          <CardFooter>
            <Button onClick={() => void submit()} disabled={post.isPending}>
              <ArrowUpFromLine />
              {post.isPending ? t('common.saving') : t('stockOut.post')}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </>
  );
}
