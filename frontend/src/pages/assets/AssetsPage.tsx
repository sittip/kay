// File: frontend/src/pages/assets/AssetsPage.tsx
// /assets — asset register: status tiles (also filters), warranty alerts, server-paged list.
import { QrCode, Search, Wrench } from 'lucide-react';
import { Link } from 'react-router';
import { ASSET_STATUSES, useAssets, useAssetStats, WARRANTY_STATES, type Asset, type AssetListParams, type AssetStatus, type WarrantyState } from '@/api/assets';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { ScanButton } from '@/components/qr/ScanButton';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDate } from '@/lib/date';
import { useListParams } from '@/lib/use-list-params';
import { cn } from '@/lib/utils';
import { WarehouseSelect } from '../stock/StockComponents';
import { AssetStatusBadge, ConditionBadge, WarrantyBadge } from './AssetComponents';
import { labelsHref } from './asset-ui';

const PAGE_SIZE = 20;
const TILES: AssetStatus[] = ['IN_STOCK', 'ASSIGNED', 'DAMAGED', 'UNDER_REPAIR', 'RETIRED'];

export function AssetsPage() {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const list = useListParams();
  const staff = can('asset.read');
  const sort = parseSort(list.get('sort'), { field: 'assetCode', dir: 'desc' });
  const status = (list.get('status') || undefined) as AssetStatus | undefined;
  const warranty = (list.get('warranty') || undefined) as WarrantyState | undefined;
  const params: AssetListParams = {
    page: list.page,
    pageSize: PAGE_SIZE,
    search: list.search || undefined,
    status,
    warranty,
    warehouseId: list.get('warehouseId') || undefined,
    mine: list.get('mine') === '1' || undefined,
    includeInactive: list.get('inactive') === '1' || undefined,
    sort: formatSort(sort),
  };
  const assets = useAssets(params);
  const stats = useAssetStats(params.warehouseId);
  const { locale } = useI18n();

  const columns: Column<Asset>[] = [
    {
      key: 'code',
      header: t('asset.code'),
      sortField: 'assetCode',
      cell: (a) => (
        <Link to={`/assets/${a.id}`} className="font-mono text-xs font-medium text-navy-700 hover:underline">
          {a.assetCode}
        </Link>
      ),
    },
    {
      key: 'product',
      header: t('asset.product'),
      sortField: 'sku',
      cell: (a) => (
        <>
          <p className="font-medium">{pick(a.productName, a.productNameTh)}</p>
          <p className="font-mono text-xs text-muted-foreground">{a.sku}</p>
        </>
      ),
    },
    { key: 'serial', header: t('asset.serial'), sortField: 'serialNumber', cell: (a) => <span className="font-mono text-xs">{a.serialNumber}</span> },
    {
      key: 'status',
      header: t('common.status'),
      sortField: 'status',
      cell: (a) => (
        <div className="flex flex-wrap gap-1">
          <AssetStatusBadge status={a.status} />
          {a.condition !== 'NEW' && a.condition !== 'GOOD' && <ConditionBadge condition={a.condition} />}
        </div>
      ),
    },
    {
      key: 'where',
      header: t('asset.whereabouts'),
      cell: (a) =>
        a.holderName ? (
          <>
            <p>{a.holderName}</p>
            <p className="text-xs text-muted-foreground">{a.departmentName ?? a.holderEmployeeCode}</p>
          </>
        ) : a.locationCode ? (
          <span className="font-mono text-xs">
            {a.warehouseCode} · {a.locationCode}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      key: 'warranty',
      header: t('asset.warrantyEnd'),
      sortField: 'warrantyEnd',
      cell: (a) => (
        <div className="space-y-1">
          <p className="whitespace-nowrap text-xs">{a.warrantyEnd ? formatDate(a.warrantyEnd, locale) : '—'}</p>
          {a.status !== 'DISPOSED' && a.status !== 'RETIRED' && <WarrantyBadge state={a.warrantyState} daysLeft={a.warrantyDaysLeft} />}
        </div>
      ),
    },
  ];

  const rows = assets.data?.data ?? [];

  return (
    <>
      <PageHeader
        title={t('asset.title')}
        description={staff ? t('asset.subtitle') : t('asset.subtitleOwn')}
        actions={
          <>
            <ScanButton />
            {staff && (
              <Button variant="outline" asChild>
                <Link to="/repairs">
                  <Wrench />
                  {t('repair.title')}
                </Link>
              </Button>
            )}
            {staff && rows.length > 0 && (
              <Button variant="outline" asChild>
                <Link to={labelsHref(rows.map((a) => a.id))} target="_blank" rel="noreferrer">
                  <QrCode />
                  {t('asset.printLabelsPage')}
                </Link>
              </Button>
            )}
          </>
        }
      />

      {staff && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7" aria-label={t('asset.summary')}>
          {TILES.map((s) => (
            <StatTile
              key={s}
              label={t(`assetStatus.${s}`)}
              value={stats.data?.byStatus[s]}
              active={status === s}
              onClick={() => list.update({ status: status === s ? undefined : s, warranty: undefined })}
            />
          ))}
          <StatTile
            label={t('warranty.EXPIRING')}
            hint={t('asset.withinDays', { days: stats.data?.warrantyAlertDays ?? 60 })}
            value={stats.data?.warrantyExpiring}
            tone="warning"
            active={warranty === 'EXPIRING'}
            onClick={() => list.update({ warranty: warranty === 'EXPIRING' ? undefined : 'EXPIRING', status: undefined })}
          />
          <StatTile
            label={t('asset.overdueReturns')}
            value={stats.data?.overdueReturns}
            tone={stats.data?.overdueReturns ? 'destructive' : undefined}
            active={false}
            onClick={() => list.update({ status: 'ASSIGNED', warranty: undefined })}
          />
        </div>
      )}

      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-3 xl:grid-cols-[2fr_1fr_1fr_1.4fr_auto_auto]">
          <div className="relative md:col-span-3 xl:col-span-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('common.search')}
              placeholder={t('asset.searchPlaceholder')}
              className="pl-9"
              value={list.searchInput}
              onChange={(e) => list.setSearchInput(e.target.value)}
            />
          </div>
          <Select aria-label={t('common.status')} value={status ?? ''} onChange={(e) => list.update({ status: e.target.value })}>
            <option value="">{t('asset.allStatuses')}</option>
            {ASSET_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`assetStatus.${s}`)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('asset.warranty')} value={warranty ?? ''} onChange={(e) => list.update({ warranty: e.target.value })}>
            <option value="">{t('asset.allWarranty')}</option>
            {WARRANTY_STATES.map((w) => (
              <option key={w} value={w}>
                {t(`warranty.${w}`)}
              </option>
            ))}
          </Select>
          {staff ? <WarehouseSelect allowAll value={params.warehouseId ?? ''} onChange={(id) => list.update({ warehouseId: id })} /> : <span />}
          <label className="flex items-center gap-2 text-sm whitespace-nowrap">
            <Checkbox checked={!!params.mine} onChange={(e) => list.update({ mine: e.target.checked ? '1' : undefined })} />
            {t('asset.onlyMine')}
          </label>
          <label className="flex items-center gap-2 text-sm whitespace-nowrap">
            <Checkbox checked={!!params.includeInactive} onChange={(e) => list.update({ inactive: e.target.checked ? '1' : undefined })} />
            {t('asset.includeInactive')}
          </label>
        </div>
        <DataTable
          label={t('asset.title')}
          columns={columns}
          rows={assets.data?.data}
          rowKey={(a) => a.id}
          loading={assets.isPending || (assets.isFetching && assets.isPlaceholderData)}
          error={assets.error}
          empty={t('asset.empty')}
          sort={sort}
          onSortChange={(s) => list.update({ sort: formatSort(s) })}
          pagination={{ page: list.page, totalPages: assets.data?.meta.totalPages ?? 1, total: assets.data?.meta.total ?? 0, onPageChange: list.setPage }}
        />
      </Card>
    </>
  );
}

function StatTile({
  label,
  hint,
  value,
  active,
  tone,
  onClick,
}: {
  label: string;
  hint?: string;
  value: number | undefined;
  active: boolean;
  tone?: 'warning' | 'destructive';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'cursor-pointer rounded-xl border bg-card p-4 text-left shadow-card transition-[border-color,box-shadow] duration-150 hover:border-navy-200 hover:shadow-raised',
        active && 'border-navy-600 ring-1 ring-navy-600 hover:border-navy-600',
      )}
    >
      <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
      <p className={cn('mt-1 text-2xl font-semibold tracking-tight tabular-nums text-navy-900', tone === 'warning' && 'text-warning', tone === 'destructive' && 'text-destructive')}>
        {value ?? '–'}
      </p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </button>
  );
}
