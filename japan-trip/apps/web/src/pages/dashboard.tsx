import type { Dashboard } from '@jtrip/shared-types';
import { keepPreviousData } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { BarPanel } from '@/components/charts';
import { FilterBar, useFilters } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Card, Loaded, Meter } from '@/components/ui/display';
import { useCan, useTrip, useTripQuery } from '@/lib/queries';
import { dateRange, money, plainRate, shortDate } from '@/lib/utils';

const blue = '#257de0';
export function DashboardPage() {
  const { values } = useFilters();
  const { data: trip } = useTrip();
  const q = useTripQuery<Dashboard>('/dashboard', values, { placeholderData: keepPreviousData });
  const editor = useCan('EDITOR');
  return (
    <>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[1.65rem] leading-tight font-black">{trip?.name ?? 'Dashboard'}</h1>
          {trip && <p className="mt-1 text-muted">{trip.destination}, {dateRange(trip.startDate, trip.endDate)}{trip.exchangeRate && trip.localCurrency !== trip.baseCurrency && `, 1 ${trip.localCurrency} = ${plainRate(trip.exchangeRate)} ${trip.baseCurrency}${trip.rateLocked ? ' (locked)' : ''}`}</p>}
        </div>
        {editor && <Button asChild variant="accent" className="max-lg:hidden"><Link to="../expenses/new"><Plus />Add expense</Link></Button>}
      </header>
      <FilterBar />
      <Loaded query={q}>{(d) => {
        const base = d.baseCurrency;
        const c = d.cards;
        const over = c.remainingBudget.startsWith('-');
        const hasBudget = Number(c.totalBudget) > 0;
        return (
          <div className={q.isPlaceholderData ? 'opacity-60 transition-opacity' : undefined}>
            <Card className="mb-4">
              <div className="grid gap-x-8 gap-y-5 sm:grid-cols-3">
                <Figure label="Total expenses" value={money(c.totalExpenses, base)} big />
                <Figure label="Total budget" value={hasBudget ? money(c.totalBudget, base) : <Link to="../budget" className="text-lg underline underline-offset-4">Set a budget</Link>} big />
                <Figure label={over ? 'Over budget' : 'Remaining budget'} value={hasBudget ? money(over ? c.remainingBudget.slice(1) : c.remainingBudget, base) : '–'} big tone={hasBudget && over ? 'text-bad' : ''} />
              </div>
              {c.utilization && <div className="mt-4 flex items-center gap-3"><Meter value={c.utilization} className="flex-1" /><span className="text-sm font-medium">{c.utilization}% used</span></div>}
            </Card>
            <Card className="mb-4 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 xl:grid-cols-6">
              <Figure label={`Total ${d.localCurrency}`} value={money(c.totalLocal, d.localCurrency)} />
              <Figure label={`Total ${base}`} value={money(c.totalExpenses, base)} />
              <Figure label="Daily average" value={money(c.dailyAverage, base)} note={`over ${c.averageDays} ${c.averageDays === 1 ? 'day' : 'days'}`} />
              <Figure label="Cash remaining" value={money(c.cashRemaining, base)} note="in wallets you can see" />
              <Figure label="Transactions" value={String(c.transactionCount)} />
              <Figure label="To be repaid" value={money(c.outstandingSettlement, base)} note={<Link to="../settlements" className="underline">Settlements</Link>} />
            </Card>
            <div className="grid gap-4 lg:grid-cols-2">
              <BarPanel className="lg:col-span-2" title="Daily spending" note={Number(d.outsideDaily) !== 0 ? `${money(d.outsideDaily, base)} was spent outside these dates` : undefined} columns currency={base} rows={d.daily.map((x) => ({ name: shortDate(x.date), amount: x.amount }))} series={[{ key: 'amount', name: 'Spent', color: blue }]} empty="No spending in these dates" />
              <BarPanel title="By category" currency={base} rows={d.byCategory} series={[{ key: 'amount', name: 'Spent', color: blue }]} empty="No expenses yet" />
              <BarPanel title="Planned and actual" currency={base} rows={d.plannedVsActual} series={[{ key: 'planned', name: 'Planned', color: '#aebbd0' }, { key: 'actual', name: 'Actual', color: blue }]} empty="Set category budgets to compare them here" />
              <BarPanel title="By traveler" note="What each person paid, and their own share" currency={base} rows={d.byMember} series={[{ key: 'paid', name: 'Paid', color: blue }, { key: 'share', name: 'Share', color: '#f47230' }]} empty="No expenses yet" />
              <BarPanel title="By payment method" currency={base} rows={d.byPaymentMethod} series={[{ key: 'amount', name: 'Spent', color: blue }]} empty="No expenses yet" />
            </div>
          </div>
        );
      }}</Loaded>
    </>
  );
}
function Figure({ label, value, note, big, tone }: { label: string; value: ReactNode; note?: ReactNode; big?: boolean; tone?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-sm text-muted">{label}</p>
      <p className={`font-display font-black text-navy-900 ${big ? 'text-[1.7rem] leading-tight' : 'text-lg'} ${tone ?? ''}`}>{value}</p>
      {note && <p className="text-sm text-muted">{note}</p>}
    </div>
  );
}
