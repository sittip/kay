// File: frontend/src/pages/lots/LotDetailPage.tsx
// /lots/:id — a lot: where it came from, its details (editable, audited), where it is now,
// the items received in it and every movement (receipt / issue / transfer / return ...) from the ledger.
import { ArrowLeft, Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { useAssets, type Asset } from '@/api/assets';
import { type LotDetail, useLot, useUpdateLot } from '@/api/lots';
import { useLedger, type LedgerEntry } from '@/api/stock';
import { DataTable, type Column } from '@/components/data-table/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Input, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { DialogShell, useSubmitError } from '@/pages/assets/AssetDialogs';
import { LotKindBadge } from './LotsPage';

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

export function LotDetailPage() {
  const { id = '' } = useParams();
  const { t, pick, date, dateTime, locale } = useI18n();
  const lot = useLot(id);
  const [editing, setEditing] = useState(false);

  if (lot.isPending) return <Skeleton className="h-96" />;
  if (lot.error || !lot.data) return <Alert variant="error">{(lot.error as Error | null)?.message}</Alert>;
  const l = lot.data;
  const qty = (v: string | null) => (v === null ? '—' : `${formatQty(v, locale)} ${l.unitCode}`);

  return (
    <>
      <Link to="/lots" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('lot.title')}
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{l.lotNo}</span>
            <LotKindBadge kind={l.kind} />
          </span>
        }
        description={
          <Link to={`/products/${l.productId}`} className="hover:underline">
            <span className="font-mono">{l.sku}</span> · {pick(l.productName, l.productNameTh)}
          </Link>
        }
        actions={
          l.canEdit && (
            <Button onClick={() => setEditing(true)}>
              <Pencil />
              {t('common.edit')}
            </Button>
          )
        }
      />

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader>
            <CardTitle>{t('lot.info')}</CardTitle>
          </CardHeader>
          <CardContent>
            {l.kind === 'OPENING' && <Alert className="mb-4">{t('lot.openingExplain')}</Alert>}
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label={t('stock.warehouse')}>
                <span className="font-mono">{l.warehouseCode}</span> · {l.warehouseName}
              </Field>
              <Field label={t('lot.receiptDoc')}>
                {l.receiptTransactionId ? (
                  <Link to={`/stock-transactions/${l.receiptTransactionId}`} className="font-mono text-primary hover:underline">
                    {l.receiptTransactionNo}
                  </Link>
                ) : (
                  '—'
                )}
              </Field>
              <Field label={t('lot.receivedAt')}>{l.kind === 'OPENING' ? '—' : dateTime(l.receivedAt)}</Field>
              <Field label={t('stockIn.supplier')}>{l.supplierName ?? '—'}</Field>
              <Field label={t('lot.receivedQty')}>
                <span className="tabular-nums">{qty(l.receivedQuantity)}</span>
              </Field>
              <Field label={t('lot.onHand')}>
                <span className="font-semibold tabular-nums" data-testid="lot-on-hand">
                  {qty(l.onHandQuantity)}
                </span>
              </Field>
              <Field label={t('lot.brand')}>{l.brand ?? '—'}</Field>
              <Field label={t('lot.model')}>{l.model ?? '—'}</Field>
              <Field label={t('lot.warranty')}>
                {l.warrantyStart || l.warrantyEnd ? `${l.warrantyStart ? date(l.warrantyStart) : '—'} → ${l.warrantyEnd ? date(l.warrantyEnd) : '—'}` : '—'}
              </Field>
              <Field label={t('lot.specification')} className="sm:col-span-2 lg:col-span-3">
                <span className="whitespace-pre-wrap">{l.specification ?? '—'}</span>
              </Field>
              <Field label={t('lot.remarks')} className="sm:col-span-2 lg:col-span-3">
                <span className="whitespace-pre-wrap">{l.remarks ?? '—'}</span>
              </Field>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('lot.whereNow')}</CardTitle>
          </CardHeader>
          <CardContent>
            {l.balances.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('lot.noneLeft')}</p>
            ) : (
              <ul className="divide-y rounded-md border text-sm" data-testid="lot-balances">
                {l.balances.map((b) => (
                  <li key={b.locationId} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="font-mono text-xs">
                      {b.warehouseCode} / {b.locationCode}
                    </span>
                    <span className="font-medium tabular-nums">{qty(b.quantity)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {l.trackingType === 'SERIALIZED' && <LotAssetsCard lotId={l.id} count={l.assetCount} />}
      <LotMovementsCard lotId={l.id} />
      {editing && <EditLotDialog lot={l} open={editing} onOpenChange={setEditing} />}
    </>
  );
}

function LotAssetsCard({ lotId, count }: { lotId: string; count: number }) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const assets = useAssets({ lotId, page, pageSize: 20, includeInactive: true });
  const columns: Column<Asset>[] = [
    {
      key: 'code',
      header: t('asset.code'),
      cell: (a) => (
        <Link to={`/assets/${a.id}`} className="font-mono text-sm text-primary hover:underline">
          {a.assetCode}
        </Link>
      ),
    },
    { key: 'sn', header: t('asset.serial'), cell: (a) => <span className="font-mono text-xs">{a.serialNumber}</span> },
    { key: 'status', header: t('common.status'), cell: (a) => <Badge variant="outline">{t(`assetStatus.${a.status}`)}</Badge> },
    { key: 'where', header: t('asset.location'), cell: (a) => (a.locationCode ? <span className="font-mono text-xs">{a.warehouseCode} / {a.locationCode}</span> : (a.holderName ?? '—')) },
  ];
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>
          {t('lot.items')} ({count})
        </CardTitle>
      </CardHeader>
      <DataTable
        label={t('lot.items')}
        columns={columns}
        rows={assets.data?.data}
        rowKey={(a) => a.id}
        loading={assets.isPending}
        error={assets.error}
        empty={t('lot.noItems')}
        pagination={{ page, totalPages: assets.data?.meta.totalPages ?? 1, total: assets.data?.meta.total ?? 0, onPageChange: setPage }}
      />
    </Card>
  );
}

function LotMovementsCard({ lotId }: { lotId: string }) {
  const { t, dateTime, locale } = useI18n();
  const [page, setPage] = useState(1);
  const ledger = useLedger({ lotId, page, pageSize: 20 });
  const columns: Column<LedgerEntry>[] = [
    { key: 'date', header: t('movement.date'), className: 'whitespace-nowrap text-xs', cell: (m) => dateTime(m.postedAt) },
    {
      key: 'doc',
      header: t('movement.document'),
      cell: (m) => (
        <>
          <Link to={`/stock-transactions/${m.transactionId}`} className="font-mono text-xs text-primary hover:underline">
            {m.transactionNo}
          </Link>
          <span className="block text-xs text-muted-foreground">{m.createdByName}</span>
        </>
      ),
    },
    { key: 'type', header: t('movement.type'), cell: (m) => <Badge variant="outline">{t(`txType.${m.transactionType}`)}</Badge> },
    {
      key: 'loc',
      header: t('product.location'),
      cell: (m) => (
        <span className="font-mono text-xs">
          {m.warehouseCode} / {m.locationCode}
          {m.assetCode ? ` · ${m.assetCode}` : ''}
        </span>
      ),
    },
    {
      key: 'qty',
      header: t('movement.qty'),
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (m) => (
        <span className={cn('font-medium', m.direction === 'IN' ? 'text-emerald-700' : 'text-red-700')}>
          {m.direction === 'IN' ? '+' : '−'}
          {formatQty(m.quantityChange.replace('-', ''), locale)}
        </span>
      ),
    },
  ];
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>{t('lot.history')}</CardTitle>
      </CardHeader>
      <DataTable
        label={t('lot.history')}
        columns={columns}
        rows={ledger.data?.data}
        rowKey={(m) => m.id}
        loading={ledger.isPending}
        error={ledger.error}
        empty={t('product.noMovements')}
        pagination={{ page, totalPages: ledger.data?.meta.totalPages ?? 1, total: ledger.data?.meta.total ?? 0, onPageChange: setPage }}
      />
    </Card>
  );
}

function EditLotDialog({ lot, open, onOpenChange }: { lot: LotDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const update = useUpdateLot(lot.id);
  const { error, setError, handle } = useSubmitError();
  const [form, setForm] = useState({
    brand: lot.brand ?? '',
    model: lot.model ?? '',
    specification: lot.specification ?? '',
    warrantyStart: lot.warrantyStart ?? '',
    warrantyEnd: lot.warrantyEnd ?? '',
    remarks: lot.remarks ?? '',
  });
  const [warrantyError, setWarrantyError] = useState<string | undefined>();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = () => {
    setError(null);
    if (form.warrantyStart && form.warrantyEnd && form.warrantyEnd < form.warrantyStart) {
      setWarrantyError(t('lot.warrantyOrder'));
      return;
    }
    setWarrantyError(undefined);
    update.mutate(
      {
        version: lot.version,
        body: {
          brand: form.brand.trim() || null,
          model: form.model.trim() || null,
          specification: form.specification.trim() || null,
          warrantyStart: form.warrantyStart || null,
          warrantyEnd: form.warrantyEnd || null,
          remarks: form.remarks.trim() || null,
        },
      },
      {
        onSuccess: () => {
          toast.success(t('common.saved'));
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
      title={t('lot.edit')}
      description={t('lot.editNote')}
      error={error}
      pending={update.isPending}
      submitLabel={t('common.save')}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="lot-brand" label={t('lot.brand')}>
          <Input id="lot-brand" value={form.brand} onChange={set('brand')} maxLength={100} />
        </FormField>
        <FormField id="lot-model" label={t('lot.model')}>
          <Input id="lot-model" value={form.model} onChange={set('model')} maxLength={100} />
        </FormField>
        <FormField id="lot-wstart" label={t('lot.warrantyStart')}>
          <Input id="lot-wstart" type="date" value={form.warrantyStart} onChange={set('warrantyStart')} />
        </FormField>
        <FormField id="lot-wend" label={t('lot.warrantyEnd')} error={warrantyError}>
          <Input id="lot-wend" type="date" value={form.warrantyEnd} onChange={set('warrantyEnd')} aria-invalid={!!warrantyError} />
        </FormField>
      </div>
      <FormField id="lot-spec" label={t('lot.specification')}>
        <Textarea id="lot-spec" rows={3} value={form.specification} onChange={set('specification')} maxLength={1000} />
      </FormField>
      <FormField id="lot-remarks" label={t('lot.remarks')}>
        <Textarea id="lot-remarks" rows={2} value={form.remarks} onChange={set('remarks')} maxLength={500} />
      </FormField>
    </DialogShell>
  );
}
