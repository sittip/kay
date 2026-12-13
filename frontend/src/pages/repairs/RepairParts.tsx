// File: frontend/src/pages/repairs/RepairParts.tsx
// Spare parts of a repair request (business rule 12): parts are taken from stock with a real STOCK_OUT
// (slot + lot, FIFO when no lot is chosen) and unused ones come back with a RETURN. A serialized part is one
// chosen IN_STOCK asset: it leaves the books as RETIRED / USED_IN_REPAIR and comes back whole if unused. The card lists every
// issued line with what was returned and what was used; no price or cost anywhere.
import { PackageMinus, PackagePlus, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { useIssueRepairParts, useReturnRepairParts, type IssuedPart, type RepairDetail } from '@/api/repairs';
import { newIdempotencyKey, useAvailability, useWarehouseSlots } from '@/api/stock';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField, Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/auth/AuthProvider';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDateTime } from '@/lib/date';
import { formatQty } from '@/lib/number';
import { DialogShell, useSubmitError } from '../assets/AssetDialogs';
import { LotSelect } from '../stock/LotSelect';
import { ProductPicker, useOperableWarehouses } from '../stock/StockComponents';
import type { ProductLite } from '../stock/stock-form';
import { isPositiveQty, returnableParts, returnQtyError } from './repair-ui';

export function PartsCard({ repair }: { repair: RepairDetail }) {
  const { t, pick, locale } = useI18n();
  const [dialog, setDialog] = useState<'issue' | 'return' | null>(null);
  const close = (open: boolean) => !open && setDialog(null);
  const parts = repair.parts;

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{t('repair.spareParts')}</CardTitle>
        <div className="flex gap-2">
          {repair.actions.issueParts && (
            <Button variant="outline" size="sm" onClick={() => setDialog('issue')}>
              <PackageMinus />
              {t('repair.issueParts')}
            </Button>
          )}
          {repair.actions.returnParts && (
            <Button variant="outline" size="sm" onClick={() => setDialog('return')}>
              <PackagePlus />
              {t('repair.returnParts')}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {parts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('repair.noParts')}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table aria-label={t('repair.spareParts')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('product.product')}</TableHead>
                  <TableHead>{t('lot.lot')}</TableHead>
                  <TableHead>{t('repair.partsDocument')}</TableHead>
                  <TableHead className="text-right">{t('repair.partsIssued')}</TableHead>
                  <TableHead className="text-right">{t('repair.partsReturned')}</TableHead>
                  <TableHead className="text-right">{t('repair.partsUsed')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {parts.map((p) => (
                  <TableRow key={p.itemId} data-testid="repair-part">
                    <TableCell>
                      <span className="font-mono text-xs">{p.sku}</span>
                      <span className="block">{pick(p.productName, p.productNameTh)}</span>
                      {p.assetId && (
                        <Link to={`/assets/${p.assetId}`} className="block font-mono text-xs text-navy-700 hover:underline" data-testid="repair-part-asset">
                          {p.assetCode} · {p.serialNumber}
                        </Link>
                      )}
                      <span className="block text-xs text-muted-foreground">
                        {p.warehouseCode}
                        {p.locationCode ? ` · ${p.locationCode}` : ''}
                      </span>
                    </TableCell>
                    <TableCell>
                      {p.lotId ? (
                        <Link to={`/lots/${p.lotId}`} className="font-mono text-xs text-navy-700 hover:underline">
                          {p.lotNo}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      <Link to={`/stock-transactions/${p.transactionId}`} className="font-mono text-xs text-navy-700 hover:underline">
                        {p.transactionNo}
                      </Link>
                      {p.documentStatus === 'REVERSED' && (
                        <Badge variant="destructive" className="ml-1">
                          {t('docStatus.REVERSED')}
                        </Badge>
                      )}
                      <span className="block text-xs text-muted-foreground">{formatDateTime(p.postedAt, locale)}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatQty(p.quantity, locale)} {p.unitCode}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatQty(p.returnedQuantity, locale)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatQty(p.usedQuantity, locale)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {repair.partDocuments.length > 0 && (
          <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {t('repair.partsDocuments')}:
            {repair.partDocuments.map((d) => (
              <Link key={d.id} to={`/stock-transactions/${d.id}`} className="font-mono text-navy-700 hover:underline">
                {d.transactionNo}
              </Link>
            ))}
          </p>
        )}
      </CardContent>
      {dialog === 'issue' && <IssuePartsDialog repair={repair} open onOpenChange={close} />}
      {dialog === 'return' && <ReturnPartsDialog repair={repair} open onOpenChange={close} />}
    </Card>
  );
}

interface IssueLine {
  uid: string;
  product: ProductLite | null;
  fromLocationId: string;
  lotId: string;
  quantity: string;
  /** SERIALIZED products: the IN_STOCK asset used as the part (it leaves the books as USED_IN_REPAIR). */
  assetId: string;
}
const emptyLine = (): IssueLine => ({ uid: newIdempotencyKey(), product: null, fromLocationId: '', lotId: '', quantity: '', assetId: '' });

function IssueLineRow({
  index,
  line,
  warehouseId,
  errors,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  line: IssueLine;
  warehouseId: string;
  errors: Record<string, string>;
  canRemove: boolean;
  onChange: (patch: Partial<IssueLine>) => void;
  onRemove: () => void;
}) {
  const { t, locale } = useI18n();
  const availability = useAvailability(line.product?.id, warehouseId || undefined);
  const data = availability.data;
  const err = (field: string) => errors[`lines.${index}.${field}`];
  const serialized = line.product?.trackingType === 'SERIALIZED';
  return (
    <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-[2fr_1.5fr_0.8fr_auto]" data-testid={`part-line-${index}`}>
      <div className="space-y-1">
        <Label>{t('product.product')}</Label>
        <ProductPicker
          label={t('stock.productOfLine', { n: index + 1 })}
          value={line.product}
          invalid={!!err('productId')}
          onChange={(product) => onChange({ product, fromLocationId: '', lotId: '', assetId: '' })}
        />
        {err('productId') && <p className="text-xs text-destructive">{err('productId')}</p>}
      </div>
      {serialized ? (
        <FormField id={`part-asset-${line.uid}`} label={t('repair.partAsset')} error={err('assetId')} className="sm:col-span-2" hint={t('repair.partAssetHint')}>
          <Select id={`part-asset-${line.uid}`} value={line.assetId} onChange={(e) => onChange({ assetId: e.target.value })} disabled={!data}>
            <option value="">{data && data.assets.length === 0 ? t('stockOut.noStock') : t('repair.selectPartAsset')}</option>
            {data?.assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.assetCode} · {a.serialNumber} · {a.locationCode}
              </option>
            ))}
          </Select>
        </FormField>
      ) : (
        <>
          <FormField id={`part-from-${line.uid}`} label={t('stockOut.fromSlot')} error={err('fromLocationId')}>
            <Select
              id={`part-from-${line.uid}`}
              value={line.fromLocationId}
              onChange={(e) => onChange({ fromLocationId: e.target.value, lotId: '' })}
              disabled={!data}
            >
              <option value="">{data && data.slots.length === 0 ? t('stockOut.noStock') : t('stock.selectSlot')}</option>
              {data?.slots.map((s) => (
                <option key={s.locationId} value={s.locationId}>
                  {s.locationCode} — {t('stockOut.available', { qty: formatQty(s.quantity, locale) })}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id={`part-qty-${line.uid}`} label={t('stock.quantity')} error={err('quantity')}>
            <Input id={`part-qty-${line.uid}`} inputMode="decimal" value={line.quantity} onChange={(e) => onChange({ quantity: e.target.value })} />
          </FormField>
        </>
      )}
      <div className="flex items-end">
        <Button type="button" variant="ghost" size="icon" aria-label={t('stock.removeLine', { n: index + 1 })} disabled={!canRemove} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      {line.product && !serialized && line.fromLocationId && (
        <LotSelect
          id={`part-lot-${line.uid}`}
          className="sm:col-span-2 sm:col-start-2"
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

function IssuePartsDialog({ repair, open, onOpenChange }: { repair: RepairDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const operable = useOperableWarehouses();
  const issue = useIssueRepairParts(repair.id);
  const { error, setError, handle } = useSubmitError();
  const [key] = useState(newIdempotencyKey);
  const [warehouseId, setWarehouseId] = useState<string>(
    operable.some((w) => w.id === repair.warehouseId) ? (repair.warehouseId ?? '') : operable.length === 1 ? operable[0].id : '',
  );
  const [lines, setLines] = useState<IssueLine[]>([emptyLine()]);
  const [remarks, setRemarks] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const update = (i: number, patch: Partial<IssueLine>) => setLines((all) => all.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const submit = () => {
    setError(null);
    const next: Record<string, string> = {};
    if (!warehouseId) next.warehouseId = t('repair.partsWarehouseRequired');
    lines.forEach((l, i) => {
      if (!l.product) next[`lines.${i}.productId`] = t('repair.partsProductRequired');
      else if (l.product.trackingType === 'SERIALIZED') {
        if (!l.assetId) next[`lines.${i}.assetId`] = t('repair.partAssetRequired');
        else if (lines.findIndex((o) => o.assetId === l.assetId) !== i) next[`lines.${i}.assetId`] = t('repair.partAssetTwice');
        return;
      } else if (!l.fromLocationId) next[`lines.${i}.fromLocationId`] = t('repair.partsSlotRequired');
      if (!isPositiveQty(l.quantity)) next[`lines.${i}.quantity`] = t('repair.partsQtyInvalid');
    });
    setErrors(next);
    if (Object.keys(next).length) return;
    issue.mutate(
      {
        key,
        body: {
          warehouseId,
          remarks: remarks.trim() || null,
          lines: lines.map((l) =>
            l.product!.trackingType === 'SERIALIZED'
              ? { productId: l.product!.id, assetId: l.assetId }
              : { productId: l.product!.id, fromLocationId: l.fromLocationId, quantity: l.quantity.trim(), lotId: l.lotId || undefined },
          ),
        },
      },
      {
        onSuccess: (res) => {
          toast.success(t('repair.partsIssuedDone', { no: res.transactionNo }));
          onOpenChange(false);
        },
        onError: handle,
      },
    );
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={`${t('repair.issueParts')} · ${repair.repairNo}`}
      description={t('repair.issuePartsHint', { name: repair.technicianName ?? t('repair.partsToMe') })}
      error={error}
      pending={issue.isPending}
      submitLabel={t('repair.issueParts')}
      wide
      onSubmit={submit}
    >
      <FormField id="parts-warehouse" label={t('stock.warehouse')} error={errors.warehouseId} required>
        <Select
          id="parts-warehouse"
          value={warehouseId}
          onChange={(e) => {
            setWarehouseId(e.target.value);
            setLines([emptyLine()]);
          }}
        >
          <option value="">—</option>
          {operable.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code} · {w.name}
            </option>
          ))}
        </Select>
      </FormField>
      {warehouseId && (
        <div className="space-y-2">
          {lines.map((line, i) => (
            <IssueLineRow
              key={line.uid}
              index={i}
              line={line}
              warehouseId={warehouseId}
              errors={errors}
              canRemove={lines.length > 1}
              onChange={(patch) => update(i, patch)}
              onRemove={() => setLines((all) => all.filter((_, j) => j !== i))}
            />
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => setLines((all) => [...all, emptyLine()])} disabled={lines.length >= 50}>
            <Plus />
            {t('repair.addPart')}
          </Button>
        </div>
      )}
      <FormField id="parts-remarks" label={t('stock.remarks')}>
        <Textarea id="parts-remarks" rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={1000} />
      </FormField>
    </DialogShell>
  );
}

function ReturnPartsDialog({ repair, open, onOpenChange }: { repair: RepairDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, pick, locale } = useI18n();
  const operable = useOperableWarehouses();
  const back = useReturnRepairParts(repair.id);
  const { error, setError, handle } = useSubmitError();
  const [key] = useState(newIdempotencyKey);
  const { me, can } = useAuth();
  // Without stock.return.create a technician (repair.parts.issue) returns only the parts issued to them.
  const anyHolder = can('stock.return.create');
  const out = useMemo(
    () => returnableParts(repair.parts).filter((p) => operable.some((w) => w.id === p.warehouseId) && (anyHolder || p.issuedToId === me?.id)),
    [repair.parts, operable, anyHolder, me?.id],
  );
  const warehouses = [...new Map(out.map((p) => [p.warehouseId, p.warehouseCode])).entries()];
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.[0] ?? '');
  const slots = useWarehouseSlots(warehouseId || undefined);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [assetBack, setAssetBack] = useState<Record<string, boolean>>({});
  const [slot, setSlot] = useState<Record<string, string>>({});
  const [remarks, setRemarks] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const shown = out.filter((p) => p.warehouseId === warehouseId);
  // The slot it came from is the natural place to put it back.
  const slotOf = (p: IssuedPart) => slot[p.itemId] ?? slots.data?.find((s) => s.fullCode === p.locationCode)?.id ?? '';

  const submit = () => {
    setError(null);
    const next: Record<string, string> = {};
    const lines: { referenceItemId: string; toLocationId: string; quantity?: string }[] = [];
    for (const p of shown) {
      if (p.assetId) {
        // A serialized part comes back whole: the asset returns to the shelf in the condition it left with.
        if (!assetBack[p.itemId]) continue;
        if (!slotOf(p)) next[`${p.itemId}.slot`] = t('repair.partsSlotRequired');
        lines.push({ referenceItemId: p.itemId, toLocationId: slotOf(p) });
        continue;
      }
      const q = (qty[p.itemId] ?? '').trim();
      if (!q) continue;
      const bad = returnQtyError(q, p.usedQuantity);
      if (bad) next[`${p.itemId}.quantity`] = bad === 'tooMany' ? t('repair.returnTooMany', { qty: formatQty(p.usedQuantity, locale) }) : t('repair.partsQtyInvalid');
      if (!slotOf(p)) next[`${p.itemId}.slot`] = t('repair.partsSlotRequired');
      lines.push({ referenceItemId: p.itemId, toLocationId: slotOf(p), quantity: q });
    }
    if (lines.length === 0) next.lines = t('repair.returnNothing');
    setErrors(next);
    if (Object.keys(next).length) return;
    back.mutate(
      { key, body: { warehouseId, remarks: remarks.trim() || null, lines } },
      {
        onSuccess: (res) => {
          toast.success(t('repair.partsReturnedDone', { no: res.transactionNo }));
          onOpenChange(false);
        },
        onError: handle,
      },
    );
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={`${t('repair.returnParts')} · ${repair.repairNo}`}
      description={t('repair.returnPartsHint')}
      error={error ?? errors.lines ?? null}
      pending={back.isPending}
      submitLabel={t('repair.returnParts')}
      wide
      onSubmit={submit}
    >
      {warehouses.length > 1 && (
        <FormField id="return-warehouse" label={t('stock.warehouse')}>
          <Select id="return-warehouse" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            {warehouses.map(([id, code]) => (
              <option key={id} value={id}>
                {code}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('repair.noReturnable')}</p>
      ) : (
        <div className="space-y-2">
          {shown.map((p) => (
            <div key={p.itemId} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[2fr_1.4fr_0.8fr]" data-testid="return-part">
              <div className="text-sm">
                <span className="font-mono text-xs">{p.sku}</span>
                <span className="block">{pick(p.productName, p.productNameTh)}</span>
                {p.assetId && (
                  <span className="block font-mono text-xs">
                    {p.assetCode} · {p.serialNumber}
                  </span>
                )}
                <span className="block text-xs text-muted-foreground">
                  {p.transactionNo}
                  {p.lotNo ? ` · ${t('lot.lot')} ${p.lotNo}` : ''} · {t('repair.stillOut', { qty: formatQty(p.usedQuantity, locale), unit: p.unitCode })}
                </span>
              </div>
              <FormField id={`return-slot-${p.itemId}`} label={t('stock.slot')} error={errors[`${p.itemId}.slot`]}>
                <Select
                  id={`return-slot-${p.itemId}`}
                  value={slotOf(p)}
                  onChange={(e) => setSlot((all) => ({ ...all, [p.itemId]: e.target.value }))}
                  disabled={!slots.data}
                >
                  <option value="">{t('stock.selectSlot')}</option>
                  {slots.data?.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullCode}
                    </option>
                  ))}
                </Select>
              </FormField>
              {p.assetId ? (
                <label className="flex items-end gap-2 pb-2 text-sm" htmlFor={`return-asset-${p.itemId}`}>
                  <input
                    id={`return-asset-${p.itemId}`}
                    type="checkbox"
                    className="size-4"
                    checked={!!assetBack[p.itemId]}
                    onChange={(e) => setAssetBack((all) => ({ ...all, [p.itemId]: e.target.checked }))}
                  />
                  {t('repair.returnAsset')}
                </label>
              ) : (
                <FormField id={`return-qty-${p.itemId}`} label={t('repair.returnQty')} error={errors[`${p.itemId}.quantity`]}>
                  <Input
                    id={`return-qty-${p.itemId}`}
                    inputMode="decimal"
                    placeholder="0"
                    value={qty[p.itemId] ?? ''}
                    onChange={(e) => setQty((all) => ({ ...all, [p.itemId]: e.target.value }))}
                  />
                </FormField>
              )}
            </div>
          ))}
        </div>
      )}
      <FormField id="return-remarks" label={t('stock.remarks')}>
        <Textarea id="return-remarks" rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={1000} />
      </FormField>
    </DialogShell>
  );
}
