// File: frontend/src/pages/dashboard/DashboardPage.tsx
// Home page. Users with dashboard.read get KPIs and charts for the warehouses they can view (or one
// of them); everybody sees the warehouses they can access.
import { AlertTriangle, Boxes, Building2, Coins, Laptop, Package, Table2, BarChart3 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  useAssetStatus,
  useDashboardSummary,
  useLowStock,
  useMonthlyMovement,
  useRecentActivities,
  useTopIssued,
  useWarrantyExpiring,
  type MonthlyMovement,
} from '@/api/reports';
import { useAuth } from '@/auth/AuthProvider';
import { GroupedBarChart, HorizontalBars, Legend, SERIES } from '@/components/charts/charts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import type { Locale } from '@/i18n/messages';
import { formatDateTime } from '@/lib/date';
import { formatMoney, formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { DocumentTypeBadge, WarehouseSelect } from '@/pages/stock/StockComponents';
import { MyWarehouses } from './MyWarehouses';

const INTL: Record<Locale, string> = { th: 'th-TH', en: 'en-US' };

export function compactNumber(n: number, locale: Locale): string {
  return new Intl.NumberFormat(INTL[locale], { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function monthLabel(month: string, locale: Locale, long = false): string {
  const [y, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(locale === 'th' ? 'th-TH-u-ca-buddhist' : 'en-GB', {
    month: long ? 'long' : 'short',
    year: long ? 'numeric' : '2-digit',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/** Change of the stock value since the start of the month, as a signed percentage (null when undefined). */
export function changePercent(now: string, start: string): number | null {
  const a = Number(now);
  const b = Number(start);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return ((a - b) / b) * 100;
}

const TILE_TONES = {
  navy: 'bg-navy-50 text-navy-700 ring-navy-200/70',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15',
  sky: 'bg-sky-50 text-sky-700 ring-sky-600/15',
  violet: 'bg-violet-50 text-violet-700 ring-violet-600/15',
  amber: 'bg-amber-50 text-amber-700 ring-amber-600/20',
} as const;

function StatTile({
  icon,
  label,
  value,
  sub,
  to,
  tone = 'navy',
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  to?: string;
  tone?: keyof typeof TILE_TONES;
}) {
  const body = (
    <Card className={cn('h-full', to && 'transition-[border-color,box-shadow] duration-150 group-hover:border-navy-200 group-hover:shadow-raised')}>
      <CardContent className="flex h-full flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
          <span className={cn('rounded-lg p-2 ring-1 ring-inset', TILE_TONES[tone])} aria-hidden>
            {icon}
          </span>
        </div>
        <div className="min-w-0">
          <p className="truncate text-2xl font-semibold tracking-tight tabular-nums text-navy-900">{value}</p>
          {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
  return to ? (
    <Link to={to} className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-navy-500">
      {body}
    </Link>
  ) : (
    body
  );
}

function Kpis({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const { data, isLoading, error } = useDashboardSummary(warehouseId);
  if (error) return <Alert variant="error">{t('dashboard.loadFailed')}</Alert>;
  if (isLoading || !data) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-[118px] rounded-xl" />
        ))}
      </div>
    );
  }
  const change = changePercent(data.stockValue, data.stockValueMonthStart);
  const reports = can('report.read');
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" data-testid="dashboard-kpis">
      <StatTile
        icon={<Coins className="size-5" />}
        tone="emerald"
        label={t('dashboard.stockValue')}
        value={`฿${formatMoney(data.stockValue, locale)}`}
        sub={change === null ? t('dashboard.sinceMonthStartNone') : t('dashboard.sinceMonthStart', { pct: `${change >= 0 ? '+' : ''}${change.toFixed(1)}%` })}
        to={reports ? '/reports?r=stock-valuation' : undefined}
      />
      <StatTile
        icon={<Boxes className="size-5" />}
        tone="navy"
        label={t('dashboard.stockQty')}
        value={formatQty(data.totalStockQty, locale)}
        sub={t('dashboard.productsInStock', { n: data.productsInStock })}
        to={reports ? '/reports?r=stock-balance' : undefined}
      />
      <StatTile
        icon={<Package className="size-5" />}
        tone="sky"
        label={t('dashboard.activeProducts')}
        value={data.activeProducts.toLocaleString(INTL[locale])}
        sub={t('dashboard.newThisMonth', { n: data.newProductsThisMonth })}
      />
      <StatTile
        icon={<Laptop className="size-5" />}
        tone="violet"
        label={t('dashboard.assets')}
        value={data.totalAssets.toLocaleString(INTL[locale])}
        sub={t('dashboard.assetsSub', { assigned: data.assignedAssets, repair: data.assetsInRepair })}
        to={reports ? '/reports?r=assets' : undefined}
      />
      <StatTile
        icon={<AlertTriangle className="size-5" />}
        tone="amber"
        label={t('dashboard.lowStock')}
        value={(data.lowStockCount + data.outOfStockCount).toLocaleString(INTL[locale])}
        sub={t('dashboard.lowStockSub', { low: data.lowStockCount, out: data.outOfStockCount })}
        to={reports ? '/reports?r=low-stock' : undefined}
      />
      <p className="text-xs text-muted-foreground sm:col-span-2 xl:col-span-5">
        <Building2 className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />
        {t('dashboard.scopeNote', { warehouses: data.totalWarehouses, branches: data.branchCount, docs: data.documentsThisMonth })}
      </p>
    </div>
  );
}

function MovementChart({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const [asTable, setAsTable] = useState(false);
  const { data, isLoading } = useMonthlyMovement(warehouseId, 12);
  const series = [
    { key: 'received', label: t('dashboard.received'), color: SERIES[0] },
    { key: 'issued', label: t('dashboard.issued'), color: SERIES[1] },
  ];
  const rows = (data ?? []).map((m: MonthlyMovement) => ({
    label: monthLabel(m.month, locale),
    fullLabel: monthLabel(m.month, locale, true),
    values: { received: Number(m.receivedValue), issued: Number(m.issuedValue) },
    raw: m,
  }));
  return (
    <Card className="xl:col-span-2">
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>{t('dashboard.monthlyTitle')}</CardTitle>
          <CardDescription>{t('dashboard.monthlyDescription')}</CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? <BarChart3 className="size-4" /> : <Table2 className="size-4" />}
          {asTable ? t('dashboard.showChart') : t('dashboard.showTable')}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-56" />
        ) : asTable ? (
          <Table data-testid="monthly-table">
            <TableHeader>
              <TableRow>
                <TableHead>{t('dashboard.month')}</TableHead>
                <TableHead className="text-right">{t('dashboard.received')}</TableHead>
                <TableHead className="text-right">{t('dashboard.issued')}</TableHead>
                <TableHead className="text-right">{t('dashboard.returned')}</TableHead>
                <TableHead className="text-right">{t('dashboard.other')}</TableHead>
                <TableHead className="text-right">{t('dashboard.net')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.raw.month}>
                  <TableCell>{r.fullLabel}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(r.raw.receivedValue, locale)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(r.raw.issuedValue, locale)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(r.raw.returnedValue, locale)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(r.raw.otherValue, locale)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(r.raw.netValue, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <>
            <Legend series={series} />
            <GroupedBarChart
              data={rows}
              series={series}
              ariaLabel={t('dashboard.monthlyTitle')}
              formatValue={(n) => `฿${formatMoney(n, locale)}`}
              formatAxis={(n) => compactNumber(n, locale)}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function TopIssued({ warehouseId }: { warehouseId: string }) {
  const { t, locale, pick } = useI18n();
  const { data, isLoading } = useTopIssued(warehouseId, 30, 8);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.topIssuedTitle')}</CardTitle>
        <CardDescription>{t('dashboard.topIssuedDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-48" />
        ) : (
          <HorizontalBars
            ariaLabel={t('dashboard.topIssuedTitle')}
            empty={t('dashboard.noIssues')}
            data={(data ?? []).map((p) => ({
              key: p.productId,
              label: <span title={p.sku}>{pick(p.name, p.nameTh)}</span>,
              value: Number(p.quantity),
              display: `${formatQty(p.quantity, locale)} ${p.unit}`,
              hint: `${p.sku} · ฿${formatMoney(p.value, locale)} · ${t('dashboard.documentsN', { n: p.documents })}`,
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

function AssetStatus({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { data, isLoading } = useAssetStatus(warehouseId);
  const total = (data ?? []).reduce((n, s) => n + s.count, 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.assetStatusTitle')}</CardTitle>
        <CardDescription>{t('dashboard.assetStatusDescription', { n: total })}</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-48" />
        ) : (
          <HorizontalBars
            ariaLabel={t('dashboard.assetStatusTitle')}
            empty={t('dashboard.noAssets')}
            data={total === 0 ? [] : (data ?? []).map((s) => ({
              key: s.status,
              label: t(`assetStatus.${s.status}` as never),
              value: s.count,
              display: s.count.toLocaleString(INTL[locale]),
              hint: total > 0 ? `${((s.count / total) * 100).toFixed(1)}%` : undefined,
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

function LowStockCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const { data, isLoading } = useLowStock(warehouseId, 8);
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>{t('dashboard.lowStockTitle')}</CardTitle>
          <CardDescription>{t('dashboard.lowStockDescription', { n: data?.total ?? 0 })}</CardDescription>
        </div>
        {can('report.read') && (
          <Button asChild variant="link" size="sm">
            <Link to="/reports?r=low-stock">{t('dashboard.viewAll')}</Link>
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-40" />
        ) : !data?.items.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('dashboard.noLowStock')}</p>
        ) : (
          <Table data-testid="low-stock-table">
            <TableHeader>
              <TableRow>
                <TableHead>{t('dashboard.product')}</TableHead>
                <TableHead className="text-right">{t('dashboard.onHand')}</TableHead>
                <TableHead className="whitespace-nowrap text-right">{t('dashboard.min')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((i) => (
                <TableRow key={i.productId}>
                  <TableCell>
                    <Link to={`/products/${i.productId}`} className="font-medium text-navy-700 hover:underline">
                      {i.sku}
                    </Link>
                    <p className="max-w-48 truncate text-xs text-muted-foreground">{i.productName}</p>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <span className="whitespace-nowrap">
                      {formatQty(i.onHand, locale)} {i.unit}
                    </span>
                    <div className="mt-1">
                      <Badge variant={i.stockStatus === 'OUT_OF_STOCK' ? 'destructive' : 'warning'} className="whitespace-nowrap">
                        <AlertTriangle className="size-3" aria-hidden />
                        {t(`stock.${i.stockStatus}` as never)}
                      </Badge>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(i.minStock, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function RecentCard({ warehouseId }: { warehouseId: string }) {
  const { t, locale } = useI18n();
  const { data, isLoading } = useRecentActivities(warehouseId, 8);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.recentTitle')}</CardTitle>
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
                    {a.toWarehouseCode && a.toWarehouseCode !== a.warehouseCode ? ` → ${a.toWarehouseCode}` : ''} · {a.postedBy ?? '—'} · {formatDateTime(a.postedAt, locale)}
                  </p>
                </div>
                <span className="shrink-0 tabular-nums text-muted-foreground">฿{formatMoney(a.totalValue, locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function WarrantyCard({ warehouseId }: { warehouseId: string }) {
  const { t } = useI18n();
  const { data, isLoading } = useWarrantyExpiring(warehouseId, 8);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.warrantyTitle')}</CardTitle>
        <CardDescription>
          {t('dashboard.warrantyDescription', { days: data?.days ?? 0, n: data?.expiringCount ?? 0, expired: data?.expiredCount ?? 0 })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-40" />
        ) : !data?.items.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('dashboard.noWarranty')}</p>
        ) : (
          <ul className="divide-y">
            {data.items.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <Link to={`/assets/${a.id}`} className="font-medium text-navy-700 hover:underline">
                    {a.assetCode}
                  </Link>
                  <p className="truncate text-xs text-muted-foreground">
                    {a.productName} · {a.warehouseCode}
                    {a.holder ? ` · ${a.holder}` : ''}
                  </p>
                </div>
                <Badge variant="warning">
                  <AlertTriangle className="size-3" aria-hidden />
                  {t('warranty.daysLeft', { days: a.daysLeft })}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function DashboardPage() {
  const { me, can } = useAuth();
  const { t, pick } = useI18n();
  const [warehouseId, setWarehouseId] = useState('');
  if (!me) return null;
  const title = t('dashboard.welcome', { name: pick(me.fullName, me.fullNameTh) });
  if (!can('dashboard.read')) {
    return (
      <>
        <PageHeader title={title} description={t('dashboard.subtitleBasic')} />
        <MyWarehouses />
      </>
    );
  }
  return (
    <>
      <PageHeader
        title={title}
        description={t('dashboard.subtitle')}
        actions={
          <div className="w-72">
            <WarehouseSelect value={warehouseId} onChange={setWarehouseId} allowAll label={t('dashboard.warehouseFilter')} />
          </div>
        }
      />
      <div className="space-y-4">
        <Kpis warehouseId={warehouseId} />
        <div className="grid gap-4 xl:grid-cols-3">
          <MovementChart warehouseId={warehouseId} />
          <TopIssued warehouseId={warehouseId} />
        </div>
        <div className="grid gap-4 xl:grid-cols-3">
          <LowStockCard warehouseId={warehouseId} />
          <AssetStatus warehouseId={warehouseId} />
          <WarrantyCard warehouseId={warehouseId} />
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <RecentCard warehouseId={warehouseId} />
          <MyWarehouses />
        </div>
      </div>
    </>
  );
}
