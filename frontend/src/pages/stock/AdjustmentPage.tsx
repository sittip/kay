// File: frontend/src/pages/stock/AdjustmentPage.tsx
// /adjustments — set the quantity of a slot to what is really there, or write off / bring back an
// asset (LOST / FOUND). Each line carries a reason code and a written reason. The quantity read when
// the line was filled in is sent as expectedQuantity: if the balance moved meanwhile the API answers
// 409 BALANCE_CHANGED instead of silently adjusting a different difference.
import { useQueryClient } from '@tanstack/react-query';
import { Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useAssets } from '@/api/assets';
import { ApiError } from '@/api/client';
import { ADJUSTMENT_REASONS, usePostAdjustment, type AdjustmentReasonCode } from '@/api/movements';
import { newIdempotencyKey, useAvailability, useWarehouseSlots } from '@/api/stock';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField, Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { ProductPicker, useAdjustableWarehouses, WarehouseSelect } from './StockComponents';
import { adjustmentDelta, buildAdjustmentBody, emptyAdjustmentLine, validateAdjustmentLines, type AdjustmentLine } from './movement-form';
import { linesFromError, todayBangkok } from './stock-form';

type Slot = { id: string; fullCode: string; name: string | null };

function AdjustmentLineRow({
  index,
  line,
  warehouseId,
  slots,
  errors,
  highlighted,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  line: AdjustmentLine;
  warehouseId: string;
  slots: Slot[];
  errors: Record<string, string>;
  highlighted: boolean;
  canRemove: boolean;
  onChange: (patch: Partial<AdjustmentLine>) => void;
  onRemove: () => void;
}) {
  const { t, pick, locale } = useI18n();
  const serialized = line.product?.trackingType === 'SERIALIZED';
  const availability = useAvailability(!serialized ? line.product?.id : undefined, warehouseId || undefined);
  const inStock = useAssets({ productId: line.product?.id, warehouseId, status: 'IN_STOCK', pageSize: 100 }, !!serialized && !!warehouseId);
  const damaged = useAssets({ productId: line.product?.id, warehouseId, status: 'DAMAGED', pageSize: 100 }, !!serialized && !!warehouseId);
  const retired = useAssets({ productId: line.product?.id, warehouseId, status: 'RETIRED', pageSize: 100 }, !!serialized && !!warehouseId);
  const err = (field: string) => errors[`lines.${index}.${field}`];
  const unit = pick(line.product?.unitName, line.product?.unitNameTh);

  // The quantity on hand of the chosen slot, captured once when the slot is chosen (or loaded).
  const onHand = useMemo(() => {
    if (serialized || !line.locationId || !availability.data) return null;
    return availability.data.slots.find((s) => s.locationId === line.locationId)?.quantity ?? '0';
  }, [serialized, line.locationId, availability.data]);
  useEffect(() => {
    if (onHand !== null && line.currentQuantity === null) onChange({ currentQuantity: onHand });
  }, [onHand, line.currentQuantity, onChange]);

  const delta = adjustmentDelta(line);
  const assetOptions = [
    ...[...(inStock.data?.data ?? []), ...(damaged.data?.data ?? [])].map((a) => ({
      id: a.id,
      label: `${a.assetCode} · SN ${a.serialNumber} · ${t(`assetStatus.${a.status}`)}`,
      lost: false,
    })),
    // Only assets written off as lost can be found again (FOUND); other retired assets stay retired.
    ...(retired.data?.data ?? [])
      .filter((a) => a.retirementCode === 'LOST')
      .map((a) => ({ id: a.id, label: `${a.assetCode} · SN ${a.serialNumber} · ${t('retirement.LOST')}`, lost: true })),
  ];
  const chosenAsset = assetOptions.find((a) => a.id === line.assetId);

  return (
    <div data-testid={`line-${index}`} className={cn('space-y-3 rounded-md border p-3', highlighted && 'border-destructive bg-red-50/50')}>
      <div className="grid gap-3 lg:grid-cols-[2fr_1.5fr_1fr_auto]">
        <div className="space-y-1">
          <Label>
            {t('stock.line', { n: index + 1 })} · {t('product.product')}
          </Label>
          <ProductPicker
            label={t('stock.productOfLine', { n: index + 1 })}
            value={line.product}
            invalid={!!err('productId')}
            onChange={(product) => onChange({ product, locationId: '', assetId: '', currentQuantity: null, newQuantity: '' })}
          />
          {err('productId') && <p className="text-xs text-destructive">{err('productId')}</p>}
        </div>
        {serialized ? (
          <FormField id={`asset-${line.uid}`} label={t('stockOut.asset')} error={err('assetId')}>
            <Select
              id={`asset-${line.uid}`}
              value={line.assetId}
              onChange={(e) => {
                const option = assetOptions.find((a) => a.id === e.target.value);
                onChange({ assetId: e.target.value, newQuantity: option ? (option.lost ? '1' : '0') : '', reasonCode: option ? (option.lost ? 'FOUND' : 'LOST') : '', locationId: '' });
              }}
              disabled={!warehouseId}
            >
              <option value="">{assetOptions.length === 0 && warehouseId ? t('stockOut.noAssets') : t('stockOut.selectAsset')}</option>
              {assetOptions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </Select>
          </FormField>
        ) : (
          <FormField id={`slot-${line.uid}`} label={t('adjust.slot')} error={err('locationId')}>
            <Select id={`slot-${line.uid}`} value={line.locationId} onChange={(e) => onChange({ locationId: e.target.value, currentQuantity: null })} disabled={!warehouseId}>
              <option value="">{warehouseId ? t('stock.selectSlot') : t('stock.selectWarehouseFirst')}</option>
              {slots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fullCode}
                  {s.name ? ` · ${s.name}` : ''}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {serialized ? (
          chosenAsset?.lost ? (
            <FormField id={`found-${line.uid}`} label={t('adjust.foundAt')} error={err('locationId')}>
              <Select id={`found-${line.uid}`} value={line.locationId} onChange={(e) => onChange({ locationId: e.target.value })}>
                <option value="">{t('stock.selectSlot')}</option>
                {slots.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fullCode}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : (
            <div className="flex items-end pb-2 text-sm text-muted-foreground">{chosenAsset ? t('adjust.writeOffAsset') : ''}</div>
          )
        ) : (
          <FormField id={`new-${line.uid}`} label={line.product ? `${t('adjust.newQuantity')} (${unit})` : t('adjust.newQuantity')} error={err('newQuantity')}>
            <Input id={`new-${line.uid}`} inputMode="decimal" value={line.newQuantity} onChange={(e) => onChange({ newQuantity: e.target.value })} />
          </FormField>
        )}
        <div className="flex items-end">
          <Button variant="ghost" size="icon" aria-label={t('stock.removeLine', { n: index + 1 })} disabled={!canRemove} onClick={onRemove}>
            <Trash2 />
          </Button>
        </div>
      </div>
      {!serialized && line.currentQuantity !== null && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid={`delta-${index}`}>
          {t('adjust.current', { qty: formatQty(line.currentQuantity, locale), unit })}
          {delta && <Badge variant={delta.startsWith('-') ? 'destructive' : delta === '0' ? 'muted' : 'success'}>{delta}</Badge>}
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_2fr_1fr]">
        <FormField id={`reason-code-${line.uid}`} label={t('adjust.reasonCode')} error={err('reasonCode')}>
          <Select id={`reason-code-${line.uid}`} value={line.reasonCode} onChange={(e) => onChange({ reasonCode: e.target.value as AdjustmentReasonCode })}>
            <option value="">{t('adjust.selectReason')}</option>
            {ADJUSTMENT_REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`adjustReason.${r}`)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id={`reason-${line.uid}`} label={t('asset.reason')} error={err('reason')}>
          <Input id={`reason-${line.uid}`} maxLength={500} value={line.reason} onChange={(e) => onChange({ reason: e.target.value })} />
        </FormField>
      </div>
    </div>
  );
}

export function AdjustmentPage() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const adjustable = useAdjustableWarehouses();
  const today = todayBangkok();
  const [key, setKey] = useState(newIdempotencyKey);
  const [header, setHeader] = useState({ warehouseId: adjustable.length === 1 ? adjustable[0].id : '', transactionDate: today, referenceDocNo: '', remarks: '' });
  const [lines, setLines] = useState<AdjustmentLine[]>([emptyAdjustmentLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ message: string; lines: number[] } | null>(null);
  const slotsQuery = useWarehouseSlots(header.warehouseId || undefined);
  const slots = useMemo(() => (slotsQuery.data ?? []).filter((s) => s.isActive), [slotsQuery.data]);
  const post = usePostAdjustment();

  const submit = async () => {
    setProblem(null);
    const all: Record<string, string> = Object.fromEntries(Object.entries(validateAdjustmentLines(lines)).map(([k, v]) => [k, t(v)]));
    if (!header.warehouseId) all.warehouseId = t('validation.required');
    setErrors(all);
    if (Object.keys(all).length) return;
    try {
      const doc = await post.mutateAsync({ body: buildAdjustmentBody(header, lines), key });
      setKey(newIdempotencyKey());
      toast.success(t('adjust.posted', { no: doc.transactionNo }));
      navigate(`/stock-transactions/${doc.id}`);
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors());
        setProblem({ message: e.message, lines: linesFromError(e.code, e.details) });
        if (e.code === 'BALANCE_CHANGED' || e.code === 'INSUFFICIENT_STOCK') {
          // Re-read the slots first, then drop the captured quantities: the lines pick up the new
          // quantity on hand and the user decides again.
          await qc.refetchQueries({ queryKey: ['stock', 'availability'] });
          setLines((ls) => ls.map((l) => ({ ...l, currentQuantity: null })));
        }
      } else {
        setProblem({ message: String(e), lines: [] });
      }
    }
  };

  if (adjustable.length === 0) {
    return (
      <>
        <PageHeader title={t('adjust.title')} />
        <Alert variant="warning">{t('adjust.noAdjustableWarehouse')}</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t('adjust.title')}
        description={t('adjust.subtitle')}
        actions={
          <Button variant="outline" asChild>
            <Link to="/stock-transactions?type=ADJUSTMENT">{t('stock.documents')}</Link>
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
                adjust
                value={header.warehouseId}
                onChange={(warehouseId) => {
                  setHeader((h) => ({ ...h, warehouseId }));
                  setLines((ls) => ls.map((l) => ({ ...l, locationId: '', assetId: '', currentQuantity: null })));
                }}
              />
            </FormField>
            <FormField id="transactionDate" label={t('stock.documentDate')} error={errors.transactionDate}>
              <Input id="transactionDate" type="date" max={today} value={header.transactionDate} onChange={(e) => setHeader((h) => ({ ...h, transactionDate: e.target.value }))} />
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
            <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, emptyAdjustmentLine()])}>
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
              <AdjustmentLineRow
                key={line.uid}
                index={i}
                line={line}
                warehouseId={header.warehouseId}
                slots={slots}
                errors={errors}
                highlighted={!!problem?.lines.includes(i)}
                canRemove={lines.length > 1}
                onChange={(patch) => setLines((ls) => ls.map((l) => (l.uid === line.uid ? { ...l, ...patch } : l)))}
                onRemove={() => setLines((ls) => ls.filter((l) => l.uid !== line.uid))}
              />
            ))}
          </CardContent>
          <CardFooter>
            <Button onClick={() => void submit()} disabled={post.isPending}>
              <SlidersHorizontal />
              {post.isPending ? t('common.saving') : t('adjust.post')}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </>
  );
}
