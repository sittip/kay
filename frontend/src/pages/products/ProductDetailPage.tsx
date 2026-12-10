// /products/:id — product information, image, stock by warehouse / location and the ledger movements.
import { ArrowLeft, ImageOff, Pencil, Power, PowerOff, Trash2, Upload } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import {
  IMAGE_MAX_BYTES,
  IMAGE_TYPES,
  useProduct,
  useProductMovements,
  useProductStock,
  useRemoveProductImage,
  useSetProductStatus,
  useUploadProductImage,
} from '@/api/catalog';
import { isApiError, type Schemas } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, type Column } from '@/components/data-table/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';
import { formatMoney, formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { StockBadge } from './ProductsPage';

type Product = Schemas['ProductDetailDto'];

export function ProductDetailPage() {
  const { id = '' } = useParams();
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const product = useProduct(id);

  if (product.isPending) return <Skeleton className="h-96" />;
  if (product.error || !product.data) return <Alert variant="error">{(product.error as Error | null)?.message}</Alert>;

  const p = product.data;
  const canManage = can('product.manage');
  const canSeeLedger = can('inventory.read');
  const refetch = () => void product.refetch();

  return (
    <>
      <Link to="/products" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('products.title')}
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {pick(p.name, p.nameTh)}
            {p.isActive ? <Badge variant="success">{t('common.active')}</Badge> : <Badge variant="muted">{t('common.inactive')}</Badge>}
          </span>
        }
        description={
          <span className="font-mono">
            {p.sku}
            {p.barcode ? ` · ${p.barcode}` : ''}
          </span>
        }
        actions={
          canManage && (
            <>
              <StatusButton product={p} onConflict={refetch} />
              <Button asChild>
                <Link to={`/products/${p.id}/edit`}>
                  <Pencil />
                  {t('common.edit')}
                </Link>
              </Button>
            </>
          )
        }
      />

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <ImageCard product={p} canManage={canManage} onConflict={refetch} />
        <InfoCard product={p} />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <WarehouseStockCard product={p} />
        {canSeeLedger && <LocationStockCard product={p} />}
      </div>
      {canSeeLedger && <MovementsCard product={p} />}
    </>
  );
}

function conflictOr(err: unknown, onConflict: () => void, t: ReturnType<typeof useI18n>['t']) {
  if (isApiError(err, 'PRECONDITION_FAILED')) {
    toast.warning(t('common.conflict'));
    onConflict();
  } else {
    toastError(err, (id) => t('common.requestId', { id }));
  }
}

function StatusButton({ product, onConflict }: { product: Product; onConflict: () => void }) {
  const { t, locale } = useI18n();
  const mutation = useSetProductStatus(product.id);
  // The API refuses (PRODUCT_HAS_STOCK) while stock remains; say so up front.
  const blocked = product.isActive && product.totalQuantity !== '0';
  return (
    <Button
      variant="outline"
      disabled={mutation.isPending || blocked}
      title={blocked ? `${t('product.deactivateHint')} (${formatQty(product.totalQuantity, locale)})` : undefined}
      onClick={async () => {
        try {
          await mutation.mutateAsync({ version: product.version, isActive: !product.isActive });
          toast.success(t('common.statusChanged'));
        } catch (err) {
          conflictOr(err, onConflict, t);
        }
      }}
    >
      {product.isActive ? <PowerOff /> : <Power />}
      {product.isActive ? t('common.deactivate') : t('common.activate')}
    </Button>
  );
}

function ImageCard({ product, canManage, onConflict }: { product: Product; canManage: boolean; onConflict: () => void }) {
  const { t, pick } = useI18n();
  const upload = useUploadProductImage(product.id);
  const remove = useRemoveProductImage(product.id);
  const inputRef = useRef<HTMLInputElement>(null);
  const [broken, setBroken] = useState(false);
  const busy = upload.isPending || remove.isPending;

  const onFile = async (file: File | undefined) => {
    if (inputRef.current) inputRef.current.value = '';
    if (!file) return;
    if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return void toast.error(t('product.imageType'));
    if (file.size > IMAGE_MAX_BYTES) return void toast.error(t('product.imageTooLarge'));
    try {
      await upload.mutateAsync({ file, version: product.version });
      setBroken(false);
      toast.success(t('product.imageUploaded'));
    } catch (err) {
      conflictOr(err, onConflict, t);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('product.image')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex aspect-square items-center justify-center overflow-hidden rounded-md border bg-muted/40">
          {product.imageUrl && !broken ? (
            <img src={product.imageUrl} alt={pick(product.name, product.nameTh)} className="size-full object-contain" onError={() => setBroken(true)} />
          ) : (
            <ImageOff className="size-10 text-muted-foreground" aria-hidden />
          )}
        </div>
        {canManage && (
          <>
            <input ref={inputRef} type="file" accept={IMAGE_TYPES.join(',')} className="sr-only" id="product-image" onChange={(e) => onFile(e.target.files?.[0])} />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => inputRef.current?.click()}>
                <Upload />
                {upload.isPending ? t('product.uploading') : t('product.uploadImage')}
              </Button>
              {product.hasImage && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    try {
                      await remove.mutateAsync({ version: product.version });
                      toast.success(t('product.imageRemoved'));
                    } catch (err) {
                      conflictOr(err, onConflict, t);
                    }
                  }}
                >
                  <Trash2 />
                  {t('product.removeImage')}
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{t('product.imageHint')}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

function InfoCard({ product: p }: { product: Product }) {
  const { t, pick, locale, dateTime } = useI18n();
  const unit = pick(p.unit.name, p.unit.nameTh);
  const specs = Object.entries(p.specifications ?? {});
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('product.general')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex flex-wrap items-baseline gap-3 rounded-md bg-navy-50 p-4">
          <span className="text-3xl font-semibold tabular-nums text-navy-900">{formatQty(p.totalQuantity, locale)}</span>
          <span className="text-sm text-muted-foreground">{unit}</span>
          <StockBadge status={p.stockStatus} />
          <span className="text-xs text-muted-foreground">{t('products.stockScopeNote')}</span>
        </div>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t('product.name')}>{p.name}</Field>
          <Field label={t('product.nameTh')}>{p.nameTh ?? '—'}</Field>
          <Field label={t('product.category')}>
            {pick(p.category.name, p.category.nameTh)}
            <span className="block text-xs text-muted-foreground">{t(`itemType.${p.itemType}`)}</span>
          </Field>
          <Field label={t('product.unit')}>{unit}</Field>
          <Field label={t('product.trackingType')}>
            <span className="flex flex-wrap gap-1">
              <Badge variant="outline">{t(`tracking.${p.trackingType}`)}</Badge>
              {p.isAsset && <Badge>{t('product.asset')}</Badge>}
            </span>
          </Field>
          <Field label={`${t('product.brand')} / ${t('product.model')}`}>{[p.brand, p.model].filter(Boolean).join(' · ') || '—'}</Field>
          <Field label={t('product.unitPrice')}>{formatMoney(p.unitPrice, locale)}</Field>
          <Field label={`${t('product.minStock')} / ${t('product.maxStock')}`}>
            {formatQty(p.minStock, locale)} / {formatQty(p.maxStock, locale)}
          </Field>
          <Field label={t('product.reorderPoint')}>{formatQty(p.reorderPoint, locale)}</Field>
          <Field label={t('product.supplier')}>{p.defaultSupplier ? `${p.defaultSupplier.code} · ${p.defaultSupplier.name}` : '—'}</Field>
          <Field label={t('product.warranty')}>{p.warrantyMonths ?? '—'}</Field>
          <Field label={t('common.updatedAt')}>{dateTime(p.updatedAt)}</Field>
          {p.description && (
            <Field label={t('product.description')} className="sm:col-span-2 lg:col-span-3">
              <p className="whitespace-pre-line">{p.description}</p>
            </Field>
          )}
        </dl>
        {specs.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium">{t('product.specifications')}</h3>
            <dl className="divide-y rounded-md border text-sm">
              {specs.map(([key, value]) => (
                <div key={key} className="grid grid-cols-[minmax(120px,1fr)_2fr] gap-3 px-3 py-2">
                  <dt className="text-muted-foreground">{key}</dt>
                  <dd>{String(value)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function WarehouseStockCard({ product: p }: { product: Product }) {
  const { t, locale } = useI18n();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('product.stockByWarehouse')}</CardTitle>
      </CardHeader>
      <DataTable<Schemas['WarehouseStockDto']>
        label={t('product.stockByWarehouse')}
        rows={p.stockByWarehouse}
        rowKey={(w) => w.warehouseId}
        empty={t('product.noStock')}
        columns={[
          { key: 'wh', header: t('product.warehouse'), cell: (w) => <><span className="font-mono text-xs">{w.warehouseCode}</span> {w.warehouseName}</> },
          { key: 'qty', header: t('product.onHand'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (w) => formatQty(w.quantity, locale) },
          { key: 'value', header: t('product.value'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (w) => formatMoney(w.totalValue, locale) },
        ]}
      />
    </Card>
  );
}

function LocationStockCard({ product: p }: { product: Product }) {
  const { t, locale, dateTime } = useI18n();
  const stock = useProductStock(p.id, true);
  const columns: Column<Schemas['LocationStockDto']>[] = [
    { key: 'wh', header: t('product.warehouse'), cell: (s) => <span className="font-mono text-xs">{s.warehouseCode}</span> },
    { key: 'loc', header: t('product.location'), cell: (s) => <span className="font-mono text-xs">{s.locationCode}</span> },
    { key: 'qty', header: t('product.onHand'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (s) => formatQty(s.quantity, locale) },
    { key: 'cost', header: t('product.avgCost'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (s) => formatMoney(s.avgCost, locale) },
    { key: 'last', header: t('movement.date'), className: 'whitespace-nowrap text-xs text-muted-foreground', cell: (s) => dateTime(s.lastMovementAt) },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('product.stockByLocation')}</CardTitle>
      </CardHeader>
      <DataTable label={t('product.stockByLocation')} columns={columns} rows={stock.data} rowKey={(s) => s.locationId} loading={stock.isPending} error={stock.error} empty={t('product.noStock')} />
    </Card>
  );
}

function MovementsCard({ product: p }: { product: Product }) {
  const { t, locale, dateTime } = useI18n();
  const [page, setPage] = useState(1);
  const movements = useProductMovements(p.id, page, true);
  const columns: Column<Schemas['MovementDto']>[] = [
    { key: 'date', header: t('movement.date'), className: 'whitespace-nowrap text-xs', cell: (m) => dateTime(m.postedAt) },
    {
      key: 'doc',
      header: t('movement.document'),
      cell: (m) => (
        <>
          <span className="font-mono text-xs">{m.transactionNo}</span>
          <span className="block text-xs text-muted-foreground">{m.createdByName ?? ''}</span>
        </>
      ),
    },
    { key: 'type', header: t('movement.type'), cell: (m) => <Badge variant="outline">{t(`txType.${m.transactionType}`)}</Badge> },
    { key: 'loc', header: t('product.location'), cell: (m) => <span className="font-mono text-xs">{m.warehouseCode} / {m.locationCode}</span> },
    {
      key: 'qty',
      header: t('movement.qty'),
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (m) => (
        <span className={cn('font-medium', m.direction === 'IN' ? 'text-emerald-700' : 'text-red-700')}>
          {m.direction === 'IN' ? '+' : '−'}
          {formatQty(m.quantity, locale)}
        </span>
      ),
    },
    { key: 'cost', header: t('product.avgCost'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (m) => formatMoney(m.unitCost, locale) },
    { key: 'balance', header: t('movement.balance'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (m) => formatQty(m.balanceQtyAfter, locale) },
  ];
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>{t('product.movements')}</CardTitle>
        <CardDescription>{t('products.stockScopeNote')}</CardDescription>
      </CardHeader>
      <DataTable
        label={t('product.movements')}
        columns={columns}
        rows={movements.data?.data}
        rowKey={(m) => m.entryNo}
        loading={movements.isPending}
        error={movements.error}
        empty={t('product.noMovements')}
        pagination={{ page, totalPages: movements.data?.meta.totalPages ?? 1, total: movements.data?.meta.total ?? 0, onPageChange: setPage }}
      />
    </Card>
  );
}
