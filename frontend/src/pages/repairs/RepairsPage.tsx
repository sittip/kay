// File: frontend/src/pages/repairs/RepairsPage.tsx
// /repairs — repair requests I may see: of the warehouses I can view (repair.read), reported by me or
// assigned to me. Summary tiles (active / overdue / waiting parts / average time), quick views and
// filters; "แจ้งซ่อม" opens the new-request form.
import { Plus, Search } from 'lucide-react';
import { Link } from 'react-router';
import {
  REPAIR_PRIORITIES,
  REPAIR_STATUSES,
  useRepairRequests,
  useRepairStats,
  type RepairListParams,
  type RepairPriority,
  type RepairRequest,
  type RepairStatus,
} from '@/api/repairs';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDateTime } from '@/lib/date';
import { useListParams } from '@/lib/use-list-params';
import { cn } from '@/lib/utils';
import { RepairPriorityBadge, RepairStatusBadge } from '../assets/AssetComponents';
import { WarehouseSelect } from '../stock/StockComponents';

const PAGE_SIZE = 20;
const VIEWS = ['active', 'overdue', 'mine', 'assignedToMe', 'all'] as const;
type View = (typeof VIEWS)[number];

export function RepairsPage() {
  const { t, pick, locale } = useI18n();
  const { can } = useAuth();
  const list = useListParams();
  const staff = can('repair.read');
  const technician = can('repair.manage');
  const sort = parseSort(list.get('sort'), { field: 'reportedAt', dir: 'desc' });
  const view = (VIEWS as readonly string[]).includes(list.get('view') ?? '') ? (list.get('view') as View) : staff ? 'active' : 'mine';
  const status = (list.get('status') || undefined) as RepairStatus | undefined;
  const params: RepairListParams = {
    page: list.page,
    pageSize: PAGE_SIZE,
    search: list.search || undefined,
    active: (view === 'active' && !status) || undefined,
    overdue: view === 'overdue' || undefined,
    mine: view === 'mine' || undefined,
    assignedToMe: view === 'assignedToMe' || undefined,
    status,
    priority: (list.get('priority') || undefined) as RepairPriority | undefined,
    warehouseId: list.get('warehouseId') || undefined,
    sort: formatSort(sort),
  };
  const repairs = useRepairRequests(params);
  const stats = useRepairStats(params.warehouseId, staff);
  const activeCount = stats.data
    ? (['REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS'] as RepairStatus[]).reduce((n, s) => n + (stats.data.byStatus[s] ?? 0), 0)
    : undefined;

  const views: View[] = staff ? (technician ? ['active', 'overdue', 'assignedToMe', 'mine', 'all'] : ['active', 'overdue', 'mine', 'all']) : technician ? ['assignedToMe', 'mine', 'all'] : ['mine', 'all'];
  const viewLabel: Record<View, string> = {
    active: t('repair.activeOnly'),
    overdue: t('repair.overdueOnly'),
    mine: t('repair.mine'),
    assignedToMe: t('repair.assignedToMe'),
    all: t('common.all'),
  };

  const columns: Column<RepairRequest>[] = [
    {
      key: 'no',
      header: t('repair.no'),
      sortField: 'repairNo',
      cell: (r) => (
        <>
          <Link to={`/repairs/${r.id}`} className="font-mono text-xs font-medium text-navy-700 hover:underline">
            {r.repairNo}
          </Link>
          <span className="mt-1 block">
            <RepairPriorityBadge priority={r.priority} />
          </span>
        </>
      ),
    },
    {
      key: 'asset',
      header: t('repair.asset'),
      cell: (r) => (
        <>
          <span className="font-mono text-xs">{r.assetCode}</span>
          <p className="text-xs text-muted-foreground">
            {pick(r.productName, r.productNameTh)} · SN {r.serialNumber}
          </p>
        </>
      ),
    },
    {
      key: 'problem',
      header: t('repair.problemDetail'),
      cell: (r) => (
        <>
          <span className="text-xs text-muted-foreground">{t(`problemType.${r.problemType}`)}</span>
          <p className="line-clamp-2">{r.problemDetail}</p>
        </>
      ),
    },
    {
      key: 'reported',
      header: t('repair.reportedAt'),
      sortField: 'reportedAt',
      className: 'whitespace-nowrap',
      cell: (r) => (
        <>
          {formatDateTime(r.reportedAt, locale)}
          <p className="text-xs text-muted-foreground">{r.reporterName}</p>
        </>
      ),
    },
    {
      key: 'technician',
      header: t('repair.technician'),
      cell: (r) => (r.technicianName ? r.technicianName : <span className="text-muted-foreground">{t('repair.unassigned')}</span>),
    },
    {
      key: 'due',
      header: t('repair.dueAt'),
      sortField: 'dueAt',
      className: 'whitespace-nowrap',
      cell: (r) => (
        <span className={cn(r.overdue && 'font-medium text-destructive')}>
          {formatDateTime(r.dueAt, locale)}
          {r.overdue && <span className="block text-xs">{t('repair.overdue')}</span>}
        </span>
      ),
    },
    { key: 'status', header: t('common.status'), sortField: 'status', cell: (r) => <RepairStatusBadge status={r.status} /> },
  ];

  return (
    <>
      <PageHeader
        title={t('repair.title')}
        description={t('repair.subtitle')}
        actions={
          can('repair.request') && (
            <Button asChild>
              <Link to="/repairs/new">
                <Plus />
                {t('repair.new')}
              </Link>
            </Button>
          )
        }
      />

      {staff && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label={t('repair.title')}>
          <Tile label={t('repair.stat.active')} value={activeCount} onClick={() => list.update({ view: 'active', status: undefined })} />
          <Tile label={t('repair.stat.overdue')} value={stats.data?.overdue} tone={stats.data?.overdue ? 'destructive' : undefined} onClick={() => list.update({ view: 'overdue', status: undefined })} />
          <Tile label={t('repair.stat.waitingParts')} value={stats.data?.byStatus.WAITING_PARTS} tone="warning" onClick={() => list.update({ view: 'all', status: 'WAITING_PARTS' })} />
          <Tile
            label={t('repair.stat.avgHours')}
            value={stats.data?.averageHours != null ? t('repair.hours', { hours: Math.round(stats.data.averageHours) }) : undefined}
          />
        </div>
      )}

      <Card>
        <div className="flex flex-wrap gap-1 border-b px-4 pt-3" role="tablist" aria-label={t('repair.title')}>
          {views.map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => list.update({ view: v, status: undefined })}
              className={cn(
                '-mb-px border-b-2 px-3 py-2 text-sm',
                view === v ? 'border-navy-700 font-medium text-navy-900' : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {viewLabel[v]}
            </button>
          ))}
        </div>
        <div className={cn('grid gap-3 border-b p-4', staff ? 'md:grid-cols-[2fr_1fr_1fr_1.4fr]' : 'md:grid-cols-[2fr_1fr_1fr]')}>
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
          <Select aria-label={t('common.status')} value={status ?? ''} onChange={(e) => list.update({ status: e.target.value || undefined })}>
            <option value="">{t('common.status')}: {t('common.all')}</option>
            {REPAIR_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`repairStatus.${s}`)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('repair.priority')} value={params.priority ?? ''} onChange={(e) => list.update({ priority: e.target.value || undefined })}>
            <option value="">{t('repair.priority')}: {t('common.all')}</option>
            {REPAIR_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {t(`repairPriority.${p}`)}
              </option>
            ))}
          </Select>
          {staff && <WarehouseSelect allowAll value={params.warehouseId ?? ''} onChange={(id) => list.update({ warehouseId: id })} />}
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

function Tile({ label, value, tone, onClick }: { label: string; value: number | string | undefined; tone?: 'warning' | 'destructive'; onClick?: () => void }) {
  const body = (
    <>
      <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
      <p className={cn('mt-1 text-2xl font-semibold tracking-tight tabular-nums text-navy-900', tone === 'warning' && 'text-warning', tone === 'destructive' && 'text-destructive')}>
        {value ?? '–'}
      </p>
    </>
  );
  const cls = 'rounded-xl border bg-card p-4 text-left shadow-card';
  return onClick ? (
    <button type="button" onClick={onClick} className={cn(cls, 'cursor-pointer transition-[border-color,box-shadow] duration-150 hover:border-navy-200 hover:shadow-raised')}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}
