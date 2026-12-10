// File: frontend/src/pages/stock/InventoryPage.tsx
// /inventory — stock on hand per product per slot, and the stock ledger (every movement).
import { Search } from 'lucide-react';
import { Link } from 'react-router';
import { ITEM_TYPES, type ItemType } from '@/api/catalog';
import { useInventoryBalances, useLedger, type InventoryBalance, type LedgerEntry } from '@/api/stock';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDateTime } from '@/lib/date';
import { formatMoney, formatQty } from '@/lib/number';
import { useListParams } from '@/lib/use-list-params';
import { cn } from '@/lib/utils';
import { WarehouseSelect } from './StockComponents';

const PAGE_SIZE = 25;

function Balances({ list }: { list: ReturnType<typeof useListParams> }) {
  const { t, pick, locale } = useI18n();
  const { can } = useAuth();
  const sort = parseSort(list.get('sort'), { field: 'sku', dir: 'asc' });
  const balances = useInventoryBalances({
    page: list.page,
    pageSize: PAGE_SIZE,
    search: list.search || undefined,
    warehouseId: list.get('warehouseId') || undefined,
    itemType: (list.get('itemType') || undefined) as ItemType | undefined,
    includeZero: list.get('zero') === '1' || undefined,
    sort: formatSort(sort),
  });
  const columns: Column<InventoryBalance>[] = [
    {
      key: 'sku',
      header: t('product.sku'),
      sortField: 'sku',
      cell: (b) =>
        can('product.read') ? (
          <Link to={`/products/${b.productId}`} className="font-mono text-xs font-medium text-navy-700 hover:underline">
            {b.sku}
          </Link>
        ) : (
          <span className="font-mono text-xs">{b.sku}</span>
        ),
    },
    {
      key: 'name',
      header: t('product.product'),
      sortField: 'productName',
      cell: (b) => (
        <>
          <p>{pick(b.productName, b.productNameTh)}</p>
          <p className="text-xs text-muted-foreground">
            {t(`itemType.${b.itemType}`)} · {t(`tracking.${b.trackingType}`)}
          </p>
        </>
      ),
    },
    { key: 'wh', header: t('stock.warehouse'), sortField: 'warehouseCode', cell: (b) => <span className="font-mono text-xs">{b.warehouseCode}</span> },
    {
      key: 'loc',
      header: t('stock.slot'),
      sortField: 'locationCode',
      cell: (b) =>
        can('warehouse.read') ? (
          <Link to={`/warehouses/${b.warehouseId}?location=${b.locationId}`} className="font-mono text-xs text-navy-700 hover:underline">
            {b.locationCode}
          </Link>
        ) : (
          <span className="font-mono text-xs">{b.locationCode}</span>
        ),
    },
    {
      key: 'qty',
      header: t('stock.onHand'),
      sortField: 'quantity',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (b) => (
        <>
          {formatQty(b.quantity, locale)} <span className="text-xs text-muted-foreground">{b.unitCode}</span>
        </>
      ),
    },
    { key: 'avg', header: t('stock.avgCost'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (b) => formatMoney(b.avgCost, locale) },
    { key: 'value', header: t('stock.totalValue'), sortField: 'totalValue', className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (b) => formatMoney(b.totalValue, locale) },
    { key: 'last', header: t('stock.lastMovement'), sortField: 'lastMovementAt', className: 'whitespace-nowrap text-xs', cell: (b) => formatDateTime(b.lastMovementAt, locale) },
  ];
  return (
    <>
      <div className="grid gap-3 border-b p-4 md:grid-cols-[2fr_1.4fr_1fr_auto]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label={t('common.search')} placeholder={t('inventory.searchPlaceholder')} className="pl-9" value={list.searchInput} onChange={(e) => list.setSearchInput(e.target.value)} />
        </div>
        <WarehouseSelect allowAll value={list.get('warehouseId')} onChange={(id) => list.update({ warehouseId: id })} />
        <Select aria-label={t('category.itemType')} value={list.get('itemType')} onChange={(e) => list.update({ itemType: e.target.value })}>
          <option value="">{t('products.allItemTypes')}</option>
          {ITEM_TYPES.map((it) => (
            <option key={it} value={it}>
              {t(`itemType.${it}`)}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm whitespace-nowrap">
          <Checkbox checked={list.get('zero') === '1'} onChange={(e) => list.update({ zero: e.target.checked ? '1' : undefined })} />
          {t('inventory.includeZero')}
        </label>
      </div>
      <DataTable
        label={t('nav.inventory')}
        columns={columns}
        rows={balances.data?.data}
        rowKey={(b) => `${b.productId}:${b.locationId}`}
        loading={balances.isPending || (balances.isFetching && balances.isPlaceholderData)}
        error={balances.error}
        empty={t('inventory.empty')}
        sort={sort}
        onSortChange={(s) => list.update({ sort: formatSort(s) })}
        pagination={{ page: list.page, totalPages: balances.data?.meta.totalPages ?? 1, total: balances.data?.meta.total ?? 0, onPageChange: list.setPage }}
      />
    </>
  );
}

function Ledger({ list }: { list: ReturnType<typeof useListParams> }) {
  const { t, locale } = useI18n();
  const ledger = useLedger({
    page: list.page,
    pageSize: PAGE_SIZE,
    search: list.search || undefined,
    warehouseId: list.get('warehouseId') || undefined,
    dateFrom: list.get('dateFrom') || undefined,
    dateTo: list.get('dateTo') || undefined,
  });
  const columns: Column<LedgerEntry>[] = [
    { key: 'at', header: t('inventory.postedAt'), className: 'whitespace-nowrap text-xs', cell: (e) => formatDateTime(e.postedAt, locale) },
    {
      key: 'doc',
      header: t('stock.documentNo'),
      cell: (e) => (
        <Link to={`/stock-transactions/${e.transactionId}`} className="font-mono text-xs text-navy-700 hover:underline">
          {e.transactionNo}
        </Link>
      ),
    },
    {
      key: 'product',
      header: t('product.product'),
      cell: (e) => (
        <>
          <p className="font-mono text-xs">{e.sku}</p>
          <p className="text-xs text-muted-foreground">{e.productName}</p>
        </>
      ),
    },
    {
      key: 'loc',
      header: t('stock.slot'),
      cell: (e) => (
        <span className="font-mono text-xs">
          {e.warehouseCode} / {e.locationCode}
          {e.assetCode && <span className="block text-muted-foreground">{e.assetCode}</span>}
        </span>
      ),
    },
    {
      key: 'qty',
      header: t('inventory.change'),
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (e) => (
        <Badge variant={e.direction === 'IN' ? 'success' : 'warning'} className="tabular-nums">
          {e.direction === 'IN' ? '+' : ''}
          {formatQty(e.quantityChange, locale)}
        </Badge>
      ),
    },
    { key: 'cost', header: t('stock.unitCost'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (e) => formatMoney(e.unitCost, locale) },
    { key: 'value', header: t('inventory.valueChange'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (e) => formatMoney(e.valueChange, locale) },
    { key: 'bal', header: t('inventory.balanceAfter'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (e) => formatQty(e.balanceQtyAfter, locale) },
    { key: 'avg', header: t('inventory.avgAfter'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (e) => formatMoney(e.avgCostAfter, locale) },
    { key: 'by', header: t('stock.createdBy'), className: 'text-xs', cell: (e) => e.createdByName },
  ];
  return (
    <>
      <div className="grid gap-3 border-b p-4 md:grid-cols-[2fr_1.4fr_1fr_1fr]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label={t('common.search')} placeholder={t('inventory.ledgerSearch')} className="pl-9" value={list.searchInput} onChange={(e) => list.setSearchInput(e.target.value)} />
        </div>
        <WarehouseSelect allowAll value={list.get('warehouseId')} onChange={(id) => list.update({ warehouseId: id })} />
        <Input type="date" aria-label={t('stock.dateFrom')} value={list.get('dateFrom')} onChange={(e) => list.update({ dateFrom: e.target.value })} />
        <Input type="date" aria-label={t('stock.dateTo')} value={list.get('dateTo')} onChange={(e) => list.update({ dateTo: e.target.value })} />
      </div>
      <DataTable
        label={t('inventory.ledger')}
        columns={columns}
        rows={ledger.data?.data}
        rowKey={(e) => e.id}
        loading={ledger.isPending || (ledger.isFetching && ledger.isPlaceholderData)}
        error={ledger.error}
        empty={t('inventory.ledgerEmpty')}
        pagination={{ page: list.page, totalPages: ledger.data?.meta.totalPages ?? 1, total: ledger.data?.meta.total ?? 0, onPageChange: list.setPage }}
      />
    </>
  );
}

export function InventoryPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const list = useListParams();
  const tab = list.get('tab') === 'ledger' ? 'ledger' : 'balances';
  const tabs = [
    { id: 'balances', label: t('inventory.balances') },
    { id: 'ledger', label: t('inventory.ledger') },
  ] as const;
  return (
    <>
      <PageHeader
        title={t('nav.inventory')}
        description={t('inventory.subtitle')}
        actions={
          <>
            {can('stock.in.create') && (
              <Button variant="outline" asChild>
                <Link to="/stock-in">{t('stockIn.title')}</Link>
              </Button>
            )}
            {can('stock.out.create', 'stock.out.self') && (
              <Button asChild>
                <Link to="/stock-out">{t('stockOut.title')}</Link>
              </Button>
            )}
          </>
        }
      />
      <div role="tablist" className="mb-3 flex gap-1 border-b">
        {tabs.map((x) => (
          <button
            key={x.id}
            role="tab"
            type="button"
            aria-selected={tab === x.id}
            className={cn('-mb-px border-b-2 px-4 py-2 text-sm', tab === x.id ? 'border-navy-700 font-medium text-navy-900' : 'border-transparent text-muted-foreground hover:text-foreground')}
            onClick={() => list.update({ tab: x.id === 'balances' ? undefined : x.id, search: undefined, sort: undefined })}
          >
            {x.label}
          </button>
        ))}
      </div>
      <Card>{tab === 'balances' ? <Balances list={list} /> : <Ledger list={list} />}</Card>
    </>
  );
}
