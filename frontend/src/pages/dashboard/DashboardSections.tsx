// File: frontend/src/pages/dashboard/DashboardSections.tsx
// V3 dashboard sections (§16): KPI panels for inventory / assets / repairs, stock by category or
// warehouse, repair charts, and the recent stock / asset / repair activity lists. Quantities only.
import { AlertTriangle, Clock3 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  useAssetActivities,
  useAssetBreakdown,
  useDashboardLots,
  useDashboardSummary,
  useRecentActivities,
  useRepairDashboard,
  useStockDistribution,
  type RecentType,
} from '@/api/reports';
import type { RepairPriority, RepairStatus } from '@/api/repairs';
import { useAuth } from '@/auth/AuthProvider';
import { GroupedBarChart, HorizontalBars, Legend, SERIES } from '@/components/charts/charts';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/feedback';
import { useI18n } from '@/i18n/I18nProvider';
import type { Locale } from '@/i18n/messages';
import { formatDateTime } from '@/lib/date';
import { formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { RepairPriorityBadge, RepairStatusBadge } from '@/pages/assets/AssetComponents';
import { DocumentTypeBadge } from '@/pages/stock/StockComponents';

const INTL: Record<Locale, string> = { th: 'th-TH', en: 'en-US' };

interface Metric {
  label: string;
  value: ReactNode;
  to?: string;
  alert?: boolean;
}

/** A titled grid of small figures; a figure with `to` links to its report or list. */
function MetricPanel({ title, metrics, testId }: { title: string; metrics: Metric[]; testId: string }) {
  return (
    <Card data-testid={testId}>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {metrics.map((m) => {
            const body = (
              <>
                <dt className="text-xs leading-snug text-muted-foreground">{m.label}</dt>
                <dd className={cn('text-lg font-semibold tabular-nums text-navy-900', m.alert && 'text-amber-700')}>
                  {m.alert && <AlertTriangle className="mr-1 inline size-3.5 align-[-1px]" aria-hidden />}
                  {m.value}
                </dd>
              </>
            );
            return m.to ? (
              <Link key={m.label} to={m.to} className="flex flex-col justify-between rounded-lg bg-muted/40 px-3 py-2 hover:bg-navy-50 focus-visible:outline-2 focus-visible:outline-navy-500">
                {body}
              </Link>
            ) : (
              <div key={m.label} className="flex flex-col justify-between rounded-lg bg-muted/40 px-3 py-2">
                {body}
              </div>
            );
          })}
        </dl>
      </CardContent>
    </Card>
  );
}

export function KpiPanels({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const { data } = useDashboardSummary(warehouseId);
  if (!data) return null;
  const n = (v: number) => v.toLocaleString(INTL[locale]);
  const report = (key: string) => (can('report.read') ? `/reports?r=${key}` : undefined);
  const repairs = data.repairs;
  return (
    <div className={cn('grid gap-4', repairs ? 'xl:grid-cols-3' : 'xl:grid-cols-2')}>
      <MetricPanel
        testId="kpi-inventory"
        title={t('dashboard.inventoryKpis')}
        metrics={[
          { label: t('dashboard.kpi.warehouses'), value: n(data.totalWarehouses), to: report('warehouses') },
          { label: t('dashboard.kpi.lowStock'), value: n(data.lowStockCount), to: report('low-stock'), alert: data.lowStockCount > 0 },
          { label: t('dashboard.kpi.outOfStock'), value: n(data.outOfStockCount), to: report('low-stock'), alert: data.outOfStockCount > 0 },
          { label: t('dashboard.activeProducts'), value: n(data.activeProducts) },
          { label: t('dashboard.kpi.lots'), value: n(data.lotsInStock), to: report('stock-by-lot') },
          { label: t('dashboard.kpi.monthIn'), value: formatQty(data.monthStockInQty, locale), to: report('stock-in') },
          { label: t('dashboard.kpi.monthOut'), value: formatQty(data.monthStockOutQty, locale), to: report('stock-out') },
        ]}
      />
      <MetricPanel
        testId="kpi-assets"
        title={t('dashboard.assetKpis')}
        metrics={[
          { label: t('dashboard.kpi.totalAssets'), value: n(data.totalAssets), to: report('assets') },
          { label: t('dashboard.kpi.warrantyExpiring'), value: n(data.warrantyExpiring), to: report('warranty-expiring'), alert: data.warrantyExpiring > 0 },
          { label: t('assetStatus.IN_STOCK'), value: n(data.assetsInStock), to: report('asset-status') },
          { label: t('assetStatus.ASSIGNED'), value: n(data.assignedAssets), to: report('asset-assignments') },
          { label: t('assetStatus.DAMAGED'), value: n(data.assetsDamaged), to: '/assets?status=DAMAGED' },
          { label: t('assetStatus.UNDER_REPAIR'), value: n(data.assetsUnderRepair) },
          { label: t('repairStatus.WAITING_PARTS'), value: n(data.assetsWaitingParts) },
          { label: t('assetStatus.RETIRED'), value: n(data.assetsRetired), to: report('asset-disposals') },
          { label: t('assetStatus.DISPOSED'), value: n(data.assetsDisposed), to: report('asset-disposals') },
        ]}
      />
      {repairs && (
        <MetricPanel
          testId="kpi-repairs"
          title={t('dashboard.repairKpis')}
          metrics={[
            { label: t('dashboard.kpi.totalRepairs'), value: n(repairs.total), to: '/repairs?view=all' },
            { label: t('dashboard.kpi.pending'), value: n(repairs.pending), to: '/repairs' },
            { label: t('repairStatus.DIAGNOSING'), value: n(repairs.diagnosing) },
            { label: t('repairStatus.UNDER_REPAIR'), value: n(repairs.inProgress) },
            { label: t('repairStatus.WAITING_PARTS'), value: n(repairs.waitingParts) },
            { label: t('repairStatus.COMPLETED'), value: n(repairs.completed) },
            { label: t('repairStatus.UNREPAIRABLE'), value: n(repairs.unrepairable) },
            { label: t('dashboard.kpi.overdue'), value: n(repairs.overdue), to: '/repairs?view=overdue', alert: repairs.overdue > 0 },
          ]}
        />
      )}
    </div>
  );
}

function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-1" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs',
            value === o.value ? 'bg-navy-700 font-medium text-white' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function StockDistributionCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const [by, setBy] = useState<'CATEGORY' | 'WAREHOUSE'>('CATEGORY');
  const { data, isLoading } = useStockDistribution(warehouseId, by, 8);
  const title = by === 'CATEGORY' ? t('dashboard.stockByCategory') : t('dashboard.stockByWarehouse');
  return (
    <Card>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription>{t('dashboard.stockDistributionDescription')}</CardDescription>
          </div>
          <Tabs
            value={by}
            onChange={setBy}
            label={title}
            options={[
              { value: 'CATEGORY', label: t('dashboard.stockByCategory') },
              { value: 'WAREHOUSE', label: t('dashboard.stockByWarehouse') },
            ]}
          />
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-48" />
        ) : (
          <HorizontalBars
            ariaLabel={title}
            empty={t('dashboard.noStock')}
            data={(data ?? []).map((d) => ({
              key: d.id,
              label: <span title={d.code}>{d.name}</span>,
              value: Number(d.quantity),
              display: formatQty(d.quantity, locale),
              hint: `${d.code} · ${t('dashboard.productsN', { n: d.products })}`,
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** Repair charts (requests per month, per problem type, most repaired assets) and the latest requests. */
export function RepairSection({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const enabled = can('repair.read');
  const { data, isLoading } = useRepairDashboard(warehouseId, enabled, 6, 5);
  if (!enabled) return null;
  const series = [
    { key: 'requested', label: t('dashboard.requested'), color: SERIES[0] },
    { key: 'completed', label: t('dashboard.repairCompleted'), color: SERIES[1] },
  ];
  const months = (data?.byMonth ?? []).map((m) => {
    const [y, mo] = m.month.split('-').map(Number);
    const fmt = (long: boolean) =>
      new Intl.DateTimeFormat(locale === 'th' ? 'th-TH-u-ca-buddhist' : 'en-GB', { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit', timeZone: 'UTC' }).format(
        new Date(Date.UTC(y, mo - 1, 1)),
      );
    return { label: fmt(false), fullLabel: fmt(true), values: { requested: m.requested, completed: m.completed } };
  });
  return (
    <div className="space-y-4" data-testid="repair-dashboard">
    <div className="grid gap-4 xl:grid-cols-3">
      <Card>
        <CardHeader>
          <CardTitle>{t('dashboard.repairsByMonth')}</CardTitle>
          <CardDescription>
            {t('dashboard.repairsByMonthDescription')}
            {data?.avgRepairHours != null && (
              <>
                {' · '}
                <Clock3 className="inline size-3.5 align-[-2px]" aria-hidden /> {t('dashboard.avgRepairHours', { h: formatQty(data.avgRepairHours, locale) })}
              </>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading ? (
            <Skeleton className="h-48" />
          ) : (
            <>
              <Legend series={series} />
              <GroupedBarChart data={months} series={series} ariaLabel={t('dashboard.repairsByMonth')} formatValue={(n) => String(n)} formatAxis={(n) => String(n)} />
            </>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('dashboard.repairsByProblem')}</CardTitle>
          <CardDescription>{t('dashboard.repairsByProblemDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-48" />
          ) : (
            <HorizontalBars
              ariaLabel={t('dashboard.repairsByProblem')}
              empty={t('dashboard.noRepairs')}
              data={(data?.byProblemType ?? []).map((p) => ({
                key: p.problemType,
                label: t(`problemType.${p.problemType}` as never),
                value: p.count,
                display: p.count.toLocaleString(INTL[locale]),
              }))}
            />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('dashboard.topRepaired')}</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-48" />
          ) : (
            <HorizontalBars
              ariaLabel={t('dashboard.topRepaired')}
              empty={t('dashboard.noRepairs')}
              data={(data?.topAssets ?? []).map((a) => ({
                key: a.assetId,
                label: (
                  <Link to={`/assets/${a.assetId}`} className="text-navy-700 hover:underline" title={a.productName}>
                    {a.assetCode}
                  </Link>
                ),
                value: a.count,
                display: t('dashboard.timesN', { n: a.count }),
                hint: a.productName,
              }))}
            />
          )}
        </CardContent>
      </Card>
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <Card data-testid="repair-by-category">
        <CardHeader>
          <CardTitle>{t('dashboard.repairsByCategory')}</CardTitle>
          <CardDescription>{t('dashboard.repairsByCategoryDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-48" />
          ) : (
            <HorizontalBars
              ariaLabel={t('dashboard.repairsByCategory')}
              empty={t('dashboard.noRepairs')}
              data={(data?.byCategory ?? []).map((c) => ({
                key: c.categoryId,
                label: <span title={c.code}>{c.name}</span>,
                value: c.requests,
                display: t('dashboard.requestsN', { n: c.requests }),
                hint: t('dashboard.failureRate', { rate: c.failureRate != null ? formatQty(c.failureRate, locale) : '–', repaired: c.repairedAssets, assets: c.assets }),
              }))}
            />
          )}
        </CardContent>
      </Card>
      <Card data-testid="repair-top-parts">
        <CardHeader>
          <CardTitle>{t('dashboard.topParts')}</CardTitle>
          <CardDescription>{t('dashboard.topPartsDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-48" />
          ) : (
            <HorizontalBars
              ariaLabel={t('dashboard.topParts')}
              empty={t('dashboard.noParts')}
              data={(data?.topParts ?? []).map((p) => ({
                key: p.productId,
                label: <span title={p.sku}>{p.name}</span>,
                value: Number(p.quantity),
                display: `${formatQty(p.quantity, locale)} ${p.unit}`,
                hint: `${p.sku} · ${t('dashboard.repairsN', { n: p.repairs })}`,
              }))}
            />
          )}
        </CardContent>
      </Card>
    </div>
    </div>
  );
}

/** Balance by lot (spec §9): the lots holding the most stock. */
export function LotBalanceCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const { data, isLoading } = useDashboardLots(warehouseId, 8);
  const linkLots = can('inventory.read');
  return (
    <Card data-testid="dashboard-lots">
      <CardHeader>
        <CardTitle>{t('dashboard.lotBalances')}</CardTitle>
        <CardDescription>{t('dashboard.lotBalancesDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-48" />
        ) : (
          <HorizontalBars
            ariaLabel={t('dashboard.lotBalances')}
            empty={t('dashboard.noLots')}
            data={(data ?? []).map((l) => ({
              key: l.lotId,
              label: linkLots ? (
                <Link to={`/lots/${l.lotId}`} className="text-navy-700 hover:underline" title={l.productName}>
                  {l.lotNo}
                </Link>
              ) : (
                <span title={l.productName}>{l.lotNo}</span>
              ),
              value: Number(l.quantity),
              display: `${formatQty(l.quantity, locale)} ${l.unit}`,
              hint: `${l.sku} ${l.productName} · ${l.warehouseCode}`,
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** Assets (not retired / disposed) per product category or per holder department. */
export function AssetBreakdownCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const [by, setBy] = useState<'CATEGORY' | 'DEPARTMENT'>('CATEGORY');
  const { data, isLoading } = useAssetBreakdown(warehouseId, by, 8);
  const title = by === 'CATEGORY' ? t('dashboard.assetsByCategoryTitle') : t('dashboard.assetsByDepartmentTitle');
  return (
    <Card data-testid="dashboard-asset-breakdown">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription>{t('dashboard.assetBreakdownDescription')}</CardDescription>
          </div>
          <Tabs
            value={by}
            onChange={setBy}
            label={title}
            options={[
              { value: 'CATEGORY', label: t('dashboard.assetsByCategory') },
              { value: 'DEPARTMENT', label: t('dashboard.assetsByDepartment') },
            ]}
          />
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-48" />
        ) : (
          <HorizontalBars
            ariaLabel={title}
            empty={t('dashboard.noAssets')}
            data={(data ?? []).map((d) => ({
              key: d.id ?? 'none',
              label: <span title={d.code ?? undefined}>{d.name ?? t('dashboard.noDepartment')}</span>,
              value: d.total,
              display: d.total.toLocaleString(INTL[locale]),
              hint: t('dashboard.assetBreakdownHint', { assigned: d.assigned, stock: d.inStock, repair: d.inRepair, damaged: d.damaged }),
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

const RECENT_TYPES: (RecentType | 'ALL')[] = ['ALL', 'STOCK_IN', 'STOCK_OUT', 'RETURN', 'TRANSFER'];

export function RecentStockCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const [type, setType] = useState<RecentType | 'ALL'>('ALL');
  const { data, isLoading } = useRecentActivities(warehouseId, 8, type === 'ALL' ? undefined : type);
  return (
    <Card>
      <CardHeader className="gap-2">
        <CardTitle>{t('dashboard.recentTitle')}</CardTitle>
        <Tabs
          value={type}
          onChange={setType}
          label={t('dashboard.recentTitle')}
          options={RECENT_TYPES.map((v) => ({ value: v, label: v === 'ALL' ? t('dashboard.recentAll') : t(`docType.${v}`) }))}
        />
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-40" />
        ) : !data?.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('dashboard.noActivity')}</p>
        ) : (
          <ul className="divide-y" data-testid="recent-activities">
            {data.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Link to={`/stock-transactions/${a.id}`} className="font-medium text-navy-700 hover:underline">
                      {a.transactionNo}
                    </Link>
                    <DocumentTypeBadge type={a.transactionType} />
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {a.warehouseCode}
                    {a.toWarehouseCode && a.toWarehouseCode !== a.warehouseCode ? ` → ${a.toWarehouseCode}` : ''} · {a.postedBy ?? '—'} ·{' '}
                    {formatDateTime(a.postedAt, locale)}
                  </p>
                </div>
                <span className="shrink-0 tabular-nums text-muted-foreground">{formatQty(a.totalQuantity, locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function RecentAssetsCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { data, isLoading } = useAssetActivities(warehouseId, 8);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.recentAssets')}</CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-40" />
        ) : !data?.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('dashboard.noActivity')}</p>
        ) : (
          <ul className="divide-y" data-testid="recent-asset-activities">
            {data.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <Link to={`/assets/${e.assetId}`} className="font-medium text-navy-700 hover:underline">
                    {e.assetCode}
                  </Link>
                  <p className="truncate text-xs text-muted-foreground">
                    {e.productName} · {e.performedBy ?? '—'} · {formatDateTime(e.occurredAt, locale)}
                  </p>
                </div>
                <Badge variant="muted" className="shrink-0">
                  {t(`assetEvent.${e.eventType}` as never)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function RecentRepairsCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const enabled = can('repair.read');
  const { data, isLoading } = useRepairDashboard(warehouseId, enabled, 6, 5);
  if (!enabled) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.recentRepairs')}</CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-40" />
        ) : !data?.recent.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('dashboard.noRepairs')}</p>
        ) : (
          <ul className="divide-y" data-testid="recent-repairs">
            {data.recent.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Link to={`/repairs/${r.id}`} className="font-medium text-navy-700 hover:underline">
                      {r.repairNo}
                    </Link>
                    <RepairPriorityBadge priority={r.priority as RepairPriority} />
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.assetCode} · {r.productName} · {formatDateTime(r.reportedAt, locale)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <RepairStatusBadge status={r.status as RepairStatus} />
                  {r.overdue && (
                    <Badge variant="destructive">
                      <AlertTriangle className="size-3" aria-hidden />
                      {t('dashboard.kpi.overdue')}
                    </Badge>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
