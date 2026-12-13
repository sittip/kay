// File: frontend/src/pages/stock/StockComponents.tsx
// Building blocks shared by the stock pages: product picker (search or scan), warehouse select,
// document type / status badges.
import { ScanLine, Search, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { useProducts } from '@/api/catalog';
import { isApiError } from '@/api/client';
import type { DocumentType, StockDocument } from '@/api/stock';
import { lookupProduct } from '@/api/warehouses';
import { useAuth } from '@/auth/AuthProvider';
import { QrScannerDialog } from '@/components/qr/QrScanner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';
import { parseScan } from '@/lib/qr';
import { cn } from '@/lib/utils';
import type { ProductLite } from './stock-form';

interface ProductLike {
  id: string;
  sku: string;
  name: string;
  nameTh: string | null;
  trackingType: 'QUANTITY' | 'SERIALIZED';
  unit: { name: string; nameTh: string | null; allowDecimal: boolean };
}

export const toProductLite = (p: ProductLike): ProductLite => ({
  id: p.id,
  sku: p.sku,
  name: p.name,
  nameTh: p.nameTh,
  trackingType: p.trackingType,
  unitName: p.unit.name,
  unitNameTh: p.unit.nameTh,
  allowDecimal: p.unit.allowDecimal,
});

/**
 * V3 Asset Officer: holds asset.issue but not the general stock permission, so the document may
 * carry serialized assets only (the API refuses quantity lines with FORBIDDEN / ASSET_ONLY).
 */
export function useAssetOnly(stockPermission: string): boolean {
  const { can } = useAuth();
  return !can(stockPermission) && can('asset.issue');
}

/** Search by SKU / name / barcode, or scan a barcode. `serializedOnly` hides quantity products, `quantityOnly` serialized ones. */
export function ProductPicker({
  value,
  onChange,
  invalid,
  label,
  serializedOnly = false,
  quantityOnly = false,
}: {
  value: ProductLite | null;
  onChange: (p: ProductLite | null) => void;
  invalid?: boolean;
  label: string;
  serializedOnly?: boolean;
  quantityOnly?: boolean;
}) {
  const { t, pick } = useI18n();
  const listId = useId();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const handle = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(handle);
  }, [text]);
  const results = useProducts({
    search: search || undefined,
    isActive: true,
    ...(serializedOnly ? { trackingType: 'SERIALIZED' as const } : quantityOnly ? { trackingType: 'QUANTITY' as const } : {}),
    page: 1,
    pageSize: 8,
    sort: 'sku:asc',
  });

  const onScan = async (raw: string) => {
    const scan = parseScan(raw);
    if (!scan || scan.kind !== 'code' || busy) return;
    setBusy(true);
    try {
      const product = await lookupProduct(scan.code);
      if (!product.isActive) toast.error(t('stock.productInactive', { sku: product.sku }));
      else if (serializedOnly && product.trackingType !== 'SERIALIZED') toast.error(t('stock.assetOnlyProduct', { sku: product.sku }));
      else if (quantityOnly && product.trackingType !== 'QUANTITY') toast.error(t('stock.quantityOnlyProduct', { sku: product.sku }));
      else {
        onChange(toProductLite(product));
        setScanning(false);
      }
    } catch (err) {
      if (isApiError(err, 'NOT_FOUND')) toast.error(t('scan.notFound', { code: raw.trim() }));
      else toastError(err, (id) => t('common.requestId', { id }));
    } finally {
      setBusy(false);
    }
  };

  if (value) {
    return (
      <div className={cn('flex min-h-10 items-center gap-2 rounded-md border bg-card px-3 py-1.5', invalid && 'border-destructive')}>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{pick(value.name, value.nameTh)}</p>
          <p className="font-mono text-xs text-muted-foreground">
            {value.sku} · {t(`tracking.${value.trackingType}`)}
          </p>
        </div>
        <Button variant="ghost" size="icon" aria-label={t('stock.changeProduct')} onClick={() => onChange(null)}>
          <X />
        </Button>
      </div>
    );
  }

  return (
    <div className="relative">
      <div className="flex gap-1">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={label}
            aria-invalid={invalid || undefined}
            aria-controls={listId}
            placeholder={t('stock.productSearch')}
            className={cn('pl-9', invalid && 'border-destructive')}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
          />
        </div>
        <Button variant="outline" size="icon" aria-label={t('scan.button')} onClick={() => setScanning(true)}>
          <ScanLine />
        </Button>
      </div>
      {open && (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border bg-card py-1 shadow-raised">
          {results.isPending && <li className="px-3 py-2 text-sm text-muted-foreground">{t('common.loading')}</li>}
          {results.data?.data.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{t('products.empty')}</li>}
          {results.data?.data.map((p) => (
            <li key={p.id} role="option" aria-selected={false}>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left hover:bg-muted"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(toProductLite(p));
                  setText('');
                  setOpen(false);
                }}
              >
                <span className="block text-sm">{pick(p.name, p.nameTh)}</span>
                <span className="block font-mono text-xs text-muted-foreground">
                  {p.sku} · {t(`tracking.${p.trackingType}`)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <QrScannerDialog open={scanning} onOpenChange={setScanning} onResult={(code) => void onScan(code)} busy={busy} />
    </div>
  );
}

/** Warehouses from the caller's profile; `operate` keeps only those the caller may post documents in. */
export function WarehouseSelect({
  id,
  value,
  onChange,
  operate,
  adjust,
  allowAll,
  disabled,
  label,
}: {
  id?: string;
  /** Accessible name; defaults to "warehouse". */
  label?: string;
  value: string;
  onChange: (id: string) => void;
  operate?: boolean;
  /** Only warehouses where the caller may adjust stock and post counts. */
  adjust?: boolean;
  allowAll?: boolean;
  disabled?: boolean;
}) {
  const { t, pick } = useI18n();
  const { me } = useAuth();
  const warehouses = (me?.warehouses ?? []).filter((w) => w.isActive && (!operate || w.canOperate) && (!adjust || w.canAdjust));
  return (
    <Select id={id} aria-label={label ?? t('stock.warehouse')} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      {allowAll ? <option value="">{t('stock.allWarehouses')}</option> : <option value="">{t('stock.selectWarehouse')}</option>}
      {warehouses.map((w) => (
        <option key={w.id} value={w.id}>
          {w.code} · {pick(w.name, w.nameTh)}
        </option>
      ))}
    </Select>
  );
}

export function useOperableWarehouses() {
  const { me } = useAuth();
  return (me?.warehouses ?? []).filter((w) => w.isActive && w.canOperate);
}

export function useAdjustableWarehouses() {
  const { me } = useAuth();
  return (me?.warehouses ?? []).filter((w) => w.isActive && w.canAdjust);
}

export function DocumentTypeBadge({ type }: { type: DocumentType }) {
  const { t } = useI18n();
  const variant =
    type === 'STOCK_IN' || type === 'RETURN' ? 'success' : type === 'STOCK_OUT' ? 'warning' : type === 'REVERSAL' ? 'destructive' : type === 'TRANSFER' ? 'default' : 'muted';
  return <Badge variant={variant}>{t(`docType.${type}`)}</Badge>;
}

export function DocumentStatusBadge({ status }: { status: StockDocument['status'] }) {
  const { t } = useI18n();
  const variant = status === 'POSTED' ? 'success' : status === 'DRAFT' ? 'muted' : 'destructive';
  return <Badge variant={variant}>{t(`docStatus.${status}`)}</Badge>;
}
