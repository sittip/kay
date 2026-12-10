// File: frontend/src/pages/stock/StockDocumentsPage.tsx
// /stock-transactions — every stock document (receipts, issues, transfers, returns, adjustments,
// count adjustments, reversals), server-paged.
import { Search } from 'lucide-react';
import { Link } from 'react-router';
import { useStockDocuments, type DocumentListParams, type DocumentType, type StockDocument } from '@/api/stock';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDate } from '@/lib/date';
import { formatMoney, formatQty } from '@/lib/number';
import { useListParams } from '@/lib/use-list-params';
import { DocumentStatusBadge, DocumentTypeBadge, WarehouseSelect } from './StockComponents';

const PAGE_SIZE = 20;
const TYPES: DocumentType[] = ['STOCK_IN', 'STOCK_OUT', 'TRANSFER', 'RETURN', 'ADJUSTMENT', 'COUNT_ADJUSTMENT', 'REVERSAL'];

export function StockDocumentsPage() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const list = useListParams();
  const sort = parseSort(list.get('sort'), { field: 'createdAt', dir: 'desc' });
  const params: DocumentListParams = {
    page: list.page,
    pageSize: PAGE_SIZE,
    search: list.search || undefined,
    type: (list.get('type') || undefined) as DocumentType | undefined,
    warehouseId: list.get('warehouseId') || undefined,
    dateFrom: list.get('dateFrom') || undefined,
    dateTo: list.get('dateTo') || undefined,
    mine: list.get('mine') === '1' || undefined,
    sort: formatSort(sort),
  };
  const documents = useStockDocuments(params);

  const columns: Column<StockDocument>[] = [
    {
      key: 'no',
      header: t('stock.documentNo'),
      sortField: 'transactionNo',
      cell: (d) => (
        <Link to={`/stock-transactions/${d.id}`} className="font-mono text-xs font-medium text-navy-700 hover:underline">
          {d.transactionNo}
        </Link>
      ),
    },
    { key: 'type', header: t('stock.documentType'), cell: (d) => <DocumentTypeBadge type={d.type} /> },
    { key: 'date', header: t('stock.documentDate'), sortField: 'transactionDate', className: 'whitespace-nowrap', cell: (d) => formatDate(d.transactionDate, locale) },
    {
      key: 'warehouse',
      header: t('stock.warehouse'),
      cell: (d) => (
        <span className="font-mono text-xs whitespace-nowrap">
          {d.warehouseCode}
          {d.type === 'TRANSFER' && d.toWarehouseCode && d.toWarehouseCode !== d.warehouseCode ? ` → ${d.toWarehouseCode}` : ''}
        </span>
      ),
    },
    {
      key: 'party',
      header: t('stock.party'),
      cell: (d) =>
        d.type === 'STOCK_OUT' || d.type === 'RETURN' ? (
          <>
            <p>{d.requesterName ?? '—'}</p>
            <p className="text-xs text-muted-foreground">{d.purpose}</p>
          </>
        ) : d.type === 'REVERSAL' ? (
          <>
            <p className="font-mono text-xs">{d.reversalOfNo}</p>
            <p className="text-xs text-muted-foreground">{d.reversalReason}</p>
          </>
        ) : d.type !== 'STOCK_IN' ? (
          <>
            <p className="font-mono text-xs">{d.referenceDocNo}</p>
            <p className="text-xs text-muted-foreground">{d.remarks}</p>
          </>
        ) : (
          <>
            <p>{d.supplierName ?? '—'}</p>
            <p className="text-xs text-muted-foreground">{d.referenceDocNo}</p>
          </>
        ),
    },
    {
      key: 'qty',
      header: t('stock.totalQuantity'),
      sortField: 'totalQuantity',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (d) => (
        <>
          {formatQty(d.totalQuantity, locale)}
          <p className="text-xs text-muted-foreground">{t('stock.lineCount', { count: d.lineCount })}</p>
        </>
      ),
    },
    { key: 'value', header: t('stock.totalValue'), sortField: 'totalValue', className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (d) => formatMoney(d.totalValue, locale) },
    { key: 'status', header: t('common.status'), cell: (d) => <DocumentStatusBadge status={d.status} /> },
    { key: 'by', header: t('stock.createdBy'), cell: (d) => <span className="text-xs">{d.createdByName}</span> },
  ];

  return (
    <>
      <PageHeader
        title={t('stock.documents')}
        description={t('stock.documentsSubtitle')}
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
      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-3 xl:grid-cols-[2fr_1fr_1.4fr_1fr_1fr_auto]">
          <div className="relative md:col-span-3 xl:col-span-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('common.search')}
              placeholder={t('stock.documentSearch')}
              className="pl-9"
              value={list.searchInput}
              onChange={(e) => list.setSearchInput(e.target.value)}
            />
          </div>
          <Select aria-label={t('stock.documentType')} value={params.type ?? ''} onChange={(e) => list.update({ type: e.target.value })}>
            <option value="">{t('stock.allTypes')}</option>
            {TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`docType.${type}`)}
              </option>
            ))}
          </Select>
          <WarehouseSelect allowAll value={params.warehouseId ?? ''} onChange={(id) => list.update({ warehouseId: id })} />
          <Input type="date" aria-label={t('stock.dateFrom')} value={params.dateFrom ?? ''} onChange={(e) => list.update({ dateFrom: e.target.value })} />
          <Input type="date" aria-label={t('stock.dateTo')} value={params.dateTo ?? ''} onChange={(e) => list.update({ dateTo: e.target.value })} />
          <label className="flex items-center gap-2 text-sm whitespace-nowrap">
            <Checkbox checked={!!params.mine} onChange={(e) => list.update({ mine: e.target.checked ? '1' : undefined })} />
            {t('stock.onlyMine')}
          </label>
        </div>
        <DataTable
          label={t('stock.documents')}
          columns={columns}
          rows={documents.data?.data}
          rowKey={(d) => d.id}
          loading={documents.isPending || (documents.isFetching && documents.isPlaceholderData)}
          error={documents.error}
          empty={t('stock.noDocuments')}
          sort={sort}
          onSortChange={(s) => list.update({ sort: formatSort(s) })}
          pagination={{ page: list.page, totalPages: documents.data?.meta.totalPages ?? 1, total: documents.data?.meta.total ?? 0, onPageChange: list.setPage }}
        />
      </Card>
    </>
  );
}
