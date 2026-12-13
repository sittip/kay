// File: frontend/src/pages/stock/TransferPage.tsx
// /transfers — move stock slot to slot, inside a warehouse or to another one. Quantity lines pick a
// source slot (showing what is on hand), serialized lines pick an asset; every line picks a destination.
// The move is costed at the source's moving average and posted in one transaction (all or nothing).
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { usePostTransfer } from '@/api/movements';
import { LotSelect } from './LotSelect';
import { newIdempotencyKey, stockKeys, useAvailability, useWarehouseSlots, type Availability } from '@/api/stock';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField, Label } from '@/components/ui/label';
import { useAuth } from '@/auth/AuthProvider';
import { useI18n } from '@/i18n/I18nProvider';
import { formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { ProductPicker, useAssetOnly, useOperableWarehouses, WarehouseSelect } from './StockComponents';
import { buildTransferBody, emptyTransferLine, validateTransferLines, type TransferLine } from './movement-form';
import { linesFromError, todayBangkok } from './stock-form';

type Slot = { id: string; fullCode: string; name: string | null; isActive: boolean };

function TransferLineRow({
  index,
  line,
  fromWarehouseId,
  destinations,
  errors,
  highlighted,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  line: TransferLine;
  fromWarehouseId: string;
  destinations: Slot[];
  errors: Record<string, string>;
  highlighted: boolean;
  canRemove: boolean;
  onChange: (patch: Partial<TransferLine>) => void;
  onRemove: () => void;
}) {
  const { t, pick, locale } = useI18n();
  const availability = useAvailability(line.product?.id, fromWarehouseId || undefined, 'transfer');
  const data = availability.data;
  const err = (field: string) => errors[`lines.${index}.${field}`];
  const serialized = line.product?.trackingType === 'SERIALIZED';
  const assetOnly = useAssetOnly('stock.transfer.create');
  const unit = pick(line.product?.unitName, line.product?.unitNameTh);

  return (
    <div data-testid={`line-${index}`} className={cn('grid gap-3 rounded-md border p-3 lg:grid-cols-[2fr_1.5fr_0.8fr_1.5fr_auto]', highlighted && 'border-destructive bg-red-50/50')}>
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
        {data && <p className="text-xs text-muted-foreground">{t('stockOut.onHandInWarehouse', { qty: formatQty(data.totalQuantity, locale), unit })}</p>}
      </div>
      {serialized ? (
        <FormField id={`asset-${line.uid}`} label={t('stockOut.asset')} error={err('assetId')} className="lg:col-span-2">
          <Select id={`asset-${line.uid}`} value={line.assetId} onChange={(e) => onChange({ assetId: e.target.value })} disabled={!data}>
            <option value="">{data && data.assets.length === 0 ? t('stockOut.noAssets') : t('stockOut.selectAsset')}</option>
            {data?.assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.assetCode} · SN {a.serialNumber} · {a.locationCode}
                {a.status !== 'IN_STOCK' ? ` · ${t(`assetStatus.${a.status}`)}` : ''}
              </option>
            ))}
          </Select>
        </FormField>
      ) : (
        <>
          <FormField id={`from-${line.uid}`} label={t('transfer.fromSlot')} error={err('fromLocationId')}>
            <Select id={`from-${line.uid}`} value={line.fromLocationId} onChange={(e) => onChange({ fromLocationId: e.target.value, lotId: '' })} disabled={!data}>
              <option value="">{data && data.slots.length === 0 ? t('stockOut.noStock') : t('stock.selectSlot')}</option>
              {data?.slots.map((s) => (
                <option key={s.locationId} value={s.locationId}>
                  {s.locationCode} — {t('stockOut.available', { qty: formatQty(s.quantity, locale) })}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id={`qty-${line.uid}`} label={line.product ? `${t('stock.quantity')} (${unit})` : t('stock.quantity')} error={err('quantity')}>
            <Input id={`qty-${line.uid}`} inputMode="decimal" value={line.quantity} onChange={(e) => onChange({ quantity: e.target.value })} />
          </FormField>
        </>
      )}
      <FormField id={`to-${line.uid}`} label={t('transfer.toSlot')} error={err('toLocationId')}>
        <Select id={`to-${line.uid}`} value={line.toLocationId} onChange={(e) => onChange({ toLocationId: e.target.value })} disabled={destinations.length === 0}>
          <option value="">{destinations.length ? t('stock.selectSlot') : t('transfer.selectDestinationFirst')}</option>
          {destinations.map((s) => (
            <option key={s.id} value={s.id}>
              {s.fullCode}
              {s.name ? ` · ${s.name}` : ''}
            </option>
          ))}
        </Select>
      </FormField>
      <div className="flex items-end">
        <Button variant="ghost" size="icon" aria-label={t('stock.removeLine', { n: index + 1 })} disabled={!canRemove} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      {!serialized && line.product && line.fromLocationId && fromWarehouseId && (
        <LotSelect
          id={`lot-${line.uid}`}
          className="lg:col-span-2 lg:col-start-2"
          productId={line.product.id}
          warehouseId={fromWarehouseId}
          locationId={line.fromLocationId}
          value={line.lotId}
          onChange={(lotId) => onChange({ lotId })}
          error={err('lotId')}
        />
      )}
    </div>
  );
}

export function TransferPage() {
  const { t } = useI18n();
  const assetOnly = useAssetOnly('stock.transfer.create');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const operable = useOperableWarehouses();
  const today = todayBangkok();
  const [key, setKey] = useState(newIdempotencyKey);
  const single = operable.length === 1 ? operable[0].id : '';
  const [header, setHeader] = useState({ fromWarehouseId: single, toWarehouseId: single, transactionDate: today, referenceDocNo: '', remarks: '' });
  const [lines, setLines] = useState<TransferLine[]>([emptyTransferLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ message: string; lines: number[] } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const { can } = useAuth();
  const slots = useWarehouseSlots(header.toWarehouseId || undefined);
  const destinations = useMemo(() => (slots.data ?? []).filter((s) => s.isActive), [slots.data]);
  const post = usePostTransfer();

  // Assets still in repair (not REPAIRED) move only with asset.override and a reason (ASSET_IN_REPAIR otherwise).
  const inRepair = lines.some((line) => {
    if (!line.assetId || !line.product || !header.fromWarehouseId) return false;
    const data = qc.getQueryData<Availability>(stockKeys.availability(line.product.id, header.fromWarehouseId, 'transfer'));
    const status = data?.assets.find((a) => a.id === line.assetId)?.status;
    return status === 'REPAIR_REQUESTED' || status === 'UNDER_REPAIR' || status === 'WAITING_PARTS';
  });

  const submit = async () => {
    setProblem(null);
    const available = new Map<string, string>();
    const assetSlots = new Map<string, string>();
    for (const line of lines) {
      if (!line.product || !header.fromWarehouseId) continue;
      const data = qc.getQueryData<Availability>(stockKeys.availability(line.product.id, header.fromWarehouseId, 'transfer'));
      for (const s of data?.slots ?? []) available.set(`${line.product.id}:${s.locationId}`, s.quantity);
      for (const a of data?.assets ?? []) assetSlots.set(a.id, a.locationId);
    }
    const all: Record<string, string> = Object.fromEntries(Object.entries(validateTransferLines(lines, available, assetSlots)).map(([k, v]) => [k, t(v)]));
    if (!header.fromWarehouseId) all.fromWarehouseId = t('validation.required');
    if (!header.toWarehouseId) all.toWarehouseId = t('validation.required');
    if (inRepair && !can('asset.override')) all.overrideReason = t('transfer.overrideDenied');
    else if (inRepair && overrideReason.trim().length < 3) all.overrideReason = t('asset.minChars', { count: 3 });
    setErrors(all);
    if (Object.keys(all).length) return;
    try {
      const body = buildTransferBody(header, lines);
      const doc = await post.mutateAsync({ body: inRepair ? { ...body, overrideReason: overrideReason.trim() } : body, key });
      setKey(newIdempotencyKey());
      toast.success(t('transfer.posted', { no: doc.transactionNo }));
      navigate(`/stock-transactions/${doc.id}`);
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors());
        setProblem({ message: e.message, lines: linesFromError(e.code, e.details) });
        if (e.code === 'INSUFFICIENT_STOCK' || e.code === 'ASSET_NOT_AVAILABLE') void qc.invalidateQueries({ queryKey: ['stock', 'availability'] });
      } else {
        setProblem({ message: String(e), lines: [] });
      }
    }
  };

  if (operable.length === 0) {
    return (
      <>
        <PageHeader title={t('transfer.title')} />
        <Alert variant="warning">{t('stock.noOperableWarehouse')}</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t('transfer.title')}
        description={assetOnly ? t('stock.assetOnlyHint') : t('transfer.subtitle')}
        actions={
          <Button variant="outline" asChild>
            <Link to="/stock-transactions?type=TRANSFER">{t('stock.documents')}</Link>
          </Button>
        }
      />
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('stock.header')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <FormField id="fromWarehouseId" label={t('transfer.fromWarehouse')} required error={errors.fromWarehouseId}>
              <WarehouseSelect
                id="fromWarehouseId"
                label={t('transfer.fromWarehouse')}
                operate
                value={header.fromWarehouseId}
                onChange={(fromWarehouseId) => {
                  setHeader((h) => ({ ...h, fromWarehouseId }));
                  setLines((ls) => ls.map((l) => ({ ...l, fromLocationId: '', assetId: '', lotId: '' })));
                }}
              />
            </FormField>
            <FormField id="toWarehouseId" label={t('transfer.toWarehouse')} required error={errors.toWarehouseId}>
              <WarehouseSelect
                id="toWarehouseId"
                label={t('transfer.toWarehouse')}
                operate
                value={header.toWarehouseId}
                onChange={(toWarehouseId) => {
                  setHeader((h) => ({ ...h, toWarehouseId }));
                  setLines((ls) => ls.map((l) => ({ ...l, toLocationId: '' })));
                }}
              />
            </FormField>
            <FormField id="transactionDate" label={t('stock.documentDate')} error={errors.transactionDate}>
              <Input id="transactionDate" type="date" max={today} value={header.transactionDate} onChange={(e) => setHeader((h) => ({ ...h, transactionDate: e.target.value }))} />
            </FormField>
            <FormField id="referenceDocNo" label={t('stock.referenceDocNo')} error={errors.referenceDocNo}>
              <Input id="referenceDocNo" maxLength={100} value={header.referenceDocNo} onChange={(e) => setHeader((h) => ({ ...h, referenceDocNo: e.target.value }))} />
            </FormField>
            <FormField id="remarks" label={t('stock.remarks')} className="md:col-span-2" error={errors.remarks}>
              <Textarea id="remarks" rows={2} maxLength={1000} value={header.remarks} onChange={(e) => setHeader((h) => ({ ...h, remarks: e.target.value }))} />
            </FormField>
            {inRepair && (
              <FormField id="overrideReason" label={t('transfer.overrideReason')} hint={t('transfer.overrideHint')} className="md:col-span-2" error={errors.overrideReason} required>
                <Textarea
                  id="overrideReason"
                  rows={2}
                  maxLength={500}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  aria-invalid={!!errors.overrideReason}
                  disabled={!can('asset.override')}
                />
              </FormField>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{t('stock.lines')}</CardTitle>
            <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, emptyTransferLine()])}>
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
              <TransferLineRow
                key={line.uid}
                index={i}
                line={line}
                fromWarehouseId={header.fromWarehouseId}
                destinations={destinations}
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
              <ArrowLeftRight />
              {post.isPending ? t('common.saving') : t('transfer.post')}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </>
  );
}
