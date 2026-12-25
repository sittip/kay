// File: frontend/src/pages/lots/LotsPage.tsx
// /lots — every lot (receipt line or OPENING stock) with where it came from and how much is left.
import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { type Lot, useLots } from '@/api/lots';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Checkbox, Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatQty } from '@/lib/number';
import { WarehouseSelect } from '@/pages/stock/StockComponents';

const PAGE_SIZE = 25;
const DEFAULT_SORT = { field: 'receivedAt', dir: 'desc' as const };

export function LotKindBadge({ kind }: { kind: Lot['kind'] }) {
  const { t } = useI18n();
  return kind === 'OPENING' ? <Badge variant="muted">{t('lot.kind.OPENING')}</Badge> : <Badge variant="outline">{t('lot.kind.RECEIPT')}</Badge>;
}

export function LotsPage() {
  const { t, pick, date, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = params.get('search') ?? '';
  const warehouseId = params.get('warehouseId') ?? '';
  const productId = params.get('productId') ?? '';
  const hasStock = params.get('hasStock') === 'true';
  const sort = parseSort(params.get('sort'), DEFAULT_SORT);
  const [searchInput, setSearchInput] = useState(search);

  // Quick changes build on each other: the router's params only catch up after its transition.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    latest.current = next;
    setParams(next, { replace: true });
  };

  useEffect(() => {
    const handle = setTimeout(() => {
      if (window.location.pathname !== pathname) return;
      if (searchInput.trim() !== (latest.current.get('search') ?? '')) update({ search: searchInput.trim() });
    }, 300);
    return () => clearTimeout(handle);
  }, [searchInput]);

  const lots = useLots({
    page,
    pageSize: PAGE_SIZE,
    sort: formatSort(sort),
    search: search || undefined,
    warehouseId: warehouseId || undefined,
    productId: productId || undefined,
    hasStock: hasStock || undefined,
  });
  const product = productId ? lots.data?.data[0] : undefined;

  const columns: Column<Lot>[] = [
    {
      key: 'lotNo',
      header: t('lot.lotNo'),
      sortField: 'lotNo',
      cell: (l) => (
        <span className="flex flex-col items-start gap-1">
          <Link to={`/lots/${l.id}`} className="font-mono text-sm font-medium text-primary hover:underline">
            {l.lotNo}
          </Link>
          {l.kind === 'OPENING' && <LotKindBadge kind={l.kind} />}
        </span>
      ),
    },
    {
      key: 'product',
      header: t('product.product'),
      sortField: 'sku',
      cell: (l) => (
        <>
          <span className="block">{pick(l.productName, l.productNameTh)}</span>
          <span className="font-mono text-xs text-muted-foreground">{l.sku}</span>
        </>
      ),
    },
    { key: 'warehouse', header: t('stock.warehouse'), cell: (l) => <span className="font-mono text-xs">{l.warehouseCode}</span> },
    {
      key: 'received',
      header: t('lot.received'),
      sortField: 'receivedAt',
      cell: (l) =>
        l.kind === 'OPENING' ? (
          <span className="text-xs text-muted-foreground">{t('lot.openingNote')}</span>
        ) : (
          <>
            <span className="block whitespace-nowrap text-xs">{date(l.receivedAt)}</span>
            {l.receiptTransactionId && (
              <Link to={`/stock-transactions/${l.receiptTransactionId}`} className="font-mono text-xs text-primary hover:underline">
                {l.receiptTransactionNo}
              </Link>
            )}
          </>
        ),
    },
    { key: 'brand', header: t('lot.brandModel'), cell: (l) => [l.brand, l.model].filter(Boolean).join(' · ') || '—' },
    { key: 'warranty', header: t('lot.warrantyEnd'), sortField: 'warrantyEnd', className: 'whitespace-nowrap text-xs', cell: (l) => (l.warrantyEnd ? date(l.warrantyEnd) : '—') },
    {
      key: 'receivedQty',
      header: t('lot.receivedQty'),
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (l) => (l.receivedQuantity ? `${formatQty(l.receivedQuantity, locale)} ${l.unitCode}` : '—'),
    },
    {
      key: 'onHand',
      header: t('lot.onHand'),
      sortField: 'onHand',
      className: 'text-right tabular-nums font-medium',
      headerClassName: 'text-right',
      cell: (l) => `${formatQty(l.onHandQuantity, locale)} ${l.unitCode}`,
    },
  ];

  return (
    <>
      <PageHeader title={t('lot.title')} description={t('lot.subtitle')} />
      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-2 xl:grid-cols-4">
          <div className="relative xl:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label={t('common.search')} placeholder={t('lot.searchPlaceholder')} className="pl-9" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          </div>
          <WarehouseSelect value={warehouseId} onChange={(id) => update({ warehouseId: id })} allowAll />
          <Label className="flex items-center gap-2 font-normal">
            <Checkbox checked={hasStock} onChange={(e) => update({ hasStock: e.target.checked ? 'true' : '' })} />
            {t('lot.onlyWithStock')}
          </Label>
          {productId && (
            <div className="flex items-center gap-2 md:col-span-2 xl:col-span-4">
              <Badge variant="default">
                {t('product.product')}: {product ? `${product.sku} · ${pick(product.productName, product.productNameTh)}` : productId}
              </Badge>
              <Button variant="ghost" size="sm" onClick={() => update({ productId: '' })}>
                <X />
                {t('lot.clearProduct')}
              </Button>
            </div>
          )}
        </div>
        <DataTable
          label={t('lot.title')}
          columns={columns}
          rows={lots.data?.data}
          rowKey={(l) => l.id}
          loading={lots.isPending}
          error={lots.error}
          empty={t('lot.empty')}
          sort={sort}
          onSortChange={(s) => update({ sort: formatSort(s) })}
          pagination={{ page, totalPages: lots.data?.meta.totalPages ?? 1, total: lots.data?.meta.total ?? 0, onPageChange: (p) => update({ page: String(p) }) }}
        />
      </Card>
    </>
  );
}
