// /products: searchable, filterable, server-paged product list with Excel export / import.
import { Download, ImageIcon, Plus, Search, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { downloadFile, ITEM_TYPES, STOCK_STATUSES, useCategories, useProducts, type ItemType, type ProductListParams, type StockStatus } from '@/api/catalog';
import type { Schemas } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { fileNameFrom, saveBlob } from '@/lib/download';
import { toastError } from '@/lib/errors';
import { formatMoney, formatQty } from '@/lib/number';
import { useListParams } from '@/lib/use-list-params';
import { pathOptions } from '@/pages/master-data/tree';
import { ImportWizard } from './ImportWizard';

const PAGE_SIZE = 20;
type Product = Schemas['ProductDto'];

export function StockBadge({ status }: { status: StockStatus }) {
  const { t } = useI18n();
  const variant = status === 'OUT_OF_STOCK' ? 'destructive' : status === 'LOW_STOCK' ? 'warning' : 'success';
  return <Badge variant={variant}>{t(`stock.${status}`)}</Badge>;
}

/** URL state -> API filters (shared by the list and the export, so both use the same filters). */
function useProductFilters() {
  const list = useListParams();
  const { locale } = useI18n();
  const status = list.get('status') || 'active';
  const sort = parseSort(list.get('sort'), { field: 'sku', dir: 'asc' });
  const filters: ProductListParams = {
    search: list.search || undefined,
    itemType: (list.get('itemType') || undefined) as ItemType | undefined,
    categoryId: list.get('categoryId') || undefined,
    stockStatus: (list.get('stockStatus') || undefined) as StockStatus | undefined,
    isActive: status === 'all' ? undefined : status === 'active',
    // The "name" column shows the Thai name in Thai, so sort by what is shown.
    sort: formatSort(sort.field === 'name' && locale === 'th' ? { ...sort, field: 'nameTh' } : sort),
  };
  return { list, status, sort, filters };
}

export function ProductsPage() {
  const { t, pick, locale } = useI18n();
  const { can } = useAuth();
  const { list, status, sort, filters } = useProductFilters();
  const products = useProducts({ ...filters, page: list.page, pageSize: PAGE_SIZE });
  const categories = useCategories(false, can('master.read'));
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const categoryOptions = useMemo(
    () =>
      pathOptions(categories.data ?? [], (c) => pick(c.name, c.nameTh)).filter((o) => !filters.itemType || o.item.itemType === filters.itemType),
    [categories.data, pick, filters.itemType],
  );

  const exportExcel = async () => {
    setExporting(true);
    try {
      // Use the search box as shown, even if its debounce has not reached the URL yet.
      const { blob, response } = await downloadFile('/api/v1/products/export', { ...filters, search: list.searchInput.trim() || undefined });
      saveBlob(blob, fileNameFrom(response.headers.get('Content-Disposition'), 'products.xlsx'));
      const rows = Number(response.headers.get('X-Export-Rows') ?? 0);
      if (response.headers.get('X-Export-Truncated') === 'true') toast.warning(t('products.exportTruncated', { count: rows.toLocaleString() }));
      else toast.success(t('products.exported', { count: rows.toLocaleString() }));
    } catch (err) {
      toastError(err, (id) => t('common.requestId', { id }));
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<Product>[] = [
    {
      key: 'sku',
      header: t('product.sku'),
      sortField: 'sku',
      cell: (p) => (
        <>
          <Link to={`/products/${p.id}`} className="font-mono text-xs font-medium text-navy-700 hover:underline">
            {p.sku}
          </Link>
          {p.barcode && <p className="font-mono text-[11px] text-muted-foreground">{p.barcode}</p>}
        </>
      ),
    },
    {
      key: 'name',
      header: t('product.product'),
      sortField: 'name',
      cell: (p) => (
        <div className="flex items-start gap-2">
          {p.hasImage && <ImageIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-label={t('product.image')} />}
          <div>
            <Link to={`/products/${p.id}`} className="font-medium hover:underline">
              {pick(p.name, p.nameTh)}
            </Link>
            <p className="text-xs text-muted-foreground">{[p.brand, p.model].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
      ),
    },
    {
      key: 'category',
      header: t('product.category'),
      sortField: 'category',
      cell: (p) => (
        <>
          <p>{pick(p.category.name, p.category.nameTh)}</p>
          <p className="text-xs text-muted-foreground">{t(`itemType.${p.itemType}`)}</p>
        </>
      ),
    },
    {
      key: 'tracking',
      header: t('product.trackingType'),
      cell: (p) => (
        <div className="flex flex-wrap gap-1">
          <Badge variant="outline">{t(`tracking.${p.trackingType}`)}</Badge>
          {p.isAsset && <Badge>{t('product.asset')}</Badge>}
        </div>
      ),
    },
    {
      key: 'price',
      header: t('product.unitPrice'),
      sortField: 'unitPrice',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (p) => formatMoney(p.unitPrice, locale),
    },
    {
      key: 'qty',
      header: t('product.onHand'),
      sortField: 'totalQuantity',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (p) => (
        <>
          {formatQty(p.totalQuantity, locale)} <span className="text-xs text-muted-foreground">{pick(p.unit.name, p.unit.nameTh)}</span>
        </>
      ),
    },
    {
      key: 'stock',
      header: t('product.stockStatus'),
      cell: (p) => (
        <div className="flex flex-wrap gap-1">
          <StockBadge status={p.stockStatus} />
          {!p.isActive && <Badge variant="muted">{t('common.inactive')}</Badge>}
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('products.title')}
        description={t('products.subtitle')}
        actions={
          <>
            {can('report.export') && (
              <Button variant="outline" onClick={exportExcel} disabled={exporting}>
                <Download />
                {t('products.export')}
              </Button>
            )}
            {can('product.import') && (
              <Button variant="outline" onClick={() => setImporting(true)}>
                <Upload />
                {t('products.import')}
              </Button>
            )}
            {can('product.manage') && (
              <Button asChild>
                <Link to="/products/new">
                  <Plus />
                  {t('products.create')}
                </Link>
              </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-2 xl:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
          <div className="relative md:col-span-2 xl:col-span-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('common.search')}
              placeholder={t('products.searchPlaceholder')}
              className="pl-9"
              value={list.searchInput}
              onChange={(e) => list.setSearchInput(e.target.value)}
            />
          </div>
          <Select aria-label={t('category.itemType')} value={filters.itemType ?? ''} onChange={(e) => list.update({ itemType: e.target.value, categoryId: undefined })}>
            <option value="">{t('products.allItemTypes')}</option>
            {ITEM_TYPES.map((it) => (
              <option key={it} value={it}>
                {t(`itemType.${it}`)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('product.category')} value={filters.categoryId ?? ''} onChange={(e) => list.update({ categoryId: e.target.value })}>
            <option value="">{t('products.allCategories')}</option>
            {categoryOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
          <Select aria-label={t('product.stockStatus')} value={filters.stockStatus ?? ''} onChange={(e) => list.update({ stockStatus: e.target.value })}>
            <option value="">{t('products.allStock')}</option>
            {STOCK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`stock.${s}`)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('common.status')} value={status} onChange={(e) => list.update({ status: e.target.value === 'active' ? undefined : e.target.value })}>
            <option value="active">{t('common.active')}</option>
            <option value="inactive">{t('common.inactive')}</option>
            <option value="all">{t('common.all')}</option>
          </Select>
        </div>
        <DataTable
          label={t('products.title')}
          columns={columns}
          rows={products.data?.data}
          rowKey={(p) => p.id}
          loading={products.isPending || (products.isFetching && products.isPlaceholderData)}
          error={products.error}
          empty={t('products.empty')}
          sort={sort}
          onSortChange={(s) => list.update({ sort: formatSort(s) })}
          pagination={{
            page: list.page,
            totalPages: products.data?.meta.totalPages ?? 1,
            total: products.data?.meta.total ?? 0,
            onPageChange: list.setPage,
          }}
          rowClassName={(p) => (p.isActive ? undefined : 'text-muted-foreground')}
        />
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">{t('products.stockScopeNote')}</p>
      </Card>
      {can('product.import') && <ImportWizard open={importing} onOpenChange={setImporting} />}
    </>
  );
}
