// File: frontend/src/pages/assets/RepairsPage.tsx
// /repairs — repairs of assets in the warehouses I can view (open ones first by default).
import { Search } from 'lucide-react';
import { Link } from 'react-router';
import { REPAIR_STATUSES, useRepairs, type Repair, type RepairListParams, type RepairStatus } from '@/api/assets';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDate } from '@/lib/date';
import { formatMoney } from '@/lib/number';
import { useListParams } from '@/lib/use-list-params';
import { WarehouseSelect } from '../stock/StockComponents';
import { RepairStatusBadge } from './AssetComponents';

const PAGE_SIZE = 20;

export function RepairsPage() {
  const { t, pick, locale } = useI18n();
  const list = useListParams();
  const sort = parseSort(list.get('sort'), { field: 'sentAt', dir: 'desc' });
  // Default view: open repairs. "all" shows every status.
  const statusParam = list.get('status') || 'OPEN_ONLY';
  const params: RepairListParams = {
    page: list.page,
    pageSize: PAGE_SIZE,
    search: list.search || undefined,
    open: statusParam === 'OPEN_ONLY' || undefined,
    status: statusParam !== 'OPEN_ONLY' && statusParam !== 'ALL' ? (statusParam as RepairStatus) : undefined,
    warehouseId: list.get('warehouseId') || undefined,
    sort: formatSort(sort),
  };
  const repairs = useRepairs(params);

  const columns: Column<Repair>[] = [
    { key: 'no', header: t('repair.no'), sortField: 'repairNo', cell: (r) => <span className="font-mono text-xs">{r.repairNo}</span> },
    {
      key: 'asset',
      header: t('asset.code'),
      cell: (r) => (
        <>
          <Link to={`/assets/${r.assetId}`} className="font-mono text-xs font-medium text-navy-700 hover:underline">
            {r.assetCode}
          </Link>
          <p className="text-xs text-muted-foreground">
            {pick(r.productName, r.productNameTh)} · SN {r.serialNumber}
          </p>
        </>
      ),
    },
    {
      key: 'problem',
      header: t('repair.problem'),
      cell: (r) => (
        <>
          <p>{r.problem}</p>
          {(r.supplierName || r.vendorName) && <p className="text-xs text-muted-foreground">{r.supplierName ?? r.vendorName}</p>}
        </>
      ),
    },
    { key: 'wh', header: t('stock.warehouse'), cell: (r) => <span className="font-mono text-xs">{r.warehouseCode}</span> },
    {
      key: 'sent',
      header: t('repair.sentAt'),
      sortField: 'sentAt',
      className: 'whitespace-nowrap',
      cell: (r) => (
        <>
          {formatDate(r.sentAt, locale)}
          <p className="text-xs text-muted-foreground">{r.createdByName}</p>
        </>
      ),
    },
    { key: 'status', header: t('common.status'), cell: (r) => <RepairStatusBadge status={r.status} /> },
    {
      key: 'cost',
      header: t('repair.cost'),
      sortField: 'cost',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r) => (r.status === 'COMPLETED' ? formatMoney(r.cost, locale) : '—'),
    },
  ];

  return (
    <>
      <PageHeader title={t('repair.title')} description={t('repair.subtitle')} />
      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-[2fr_1fr_1.4fr]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('common.search')}
              placeholder={t('repair.searchPlaceholder')}
              className="pl-9"
              value={list.searchInput}
              onChange={(e) => list.setSearchInput(e.target.value)}
            />
          </div>
          <Select aria-label={t('common.status')} value={statusParam} onChange={(e) => list.update({ status: e.target.value === 'OPEN_ONLY' ? undefined : e.target.value })}>
            <option value="OPEN_ONLY">{t('repair.openOnly')}</option>
            <option value="ALL">{t('common.all')}</option>
            {REPAIR_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`repairStatus.${s}`)}
              </option>
            ))}
          </Select>
          <WarehouseSelect allowAll value={params.warehouseId ?? ''} onChange={(id) => list.update({ warehouseId: id })} />
        </div>
        <DataTable
          label={t('repair.title')}
          columns={columns}
          rows={repairs.data?.data}
          rowKey={(r) => r.id}
          loading={repairs.isPending || (repairs.isFetching && repairs.isPlaceholderData)}
          error={repairs.error}
          empty={t('repair.none')}
          sort={sort}
          onSortChange={(s) => list.update({ sort: formatSort(s) })}
          pagination={{ page: list.page, totalPages: repairs.data?.meta.totalPages ?? 1, total: repairs.data?.meta.total ?? 0, onPageChange: list.setPage }}
        />
      </Card>
    </>
  );
}
