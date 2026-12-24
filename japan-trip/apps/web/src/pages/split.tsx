import type { Expense, Page, SettlementOverview } from '@jtrip/shared-types';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, Empty, Loaded, PageHeader, Pager, td, th } from '@/components/ui/display';
import { useCan, useTrip, useTripQuery } from '@/lib/queries';
import { cn, money } from '@/lib/utils';
import { ExpenseList } from './expenses';

export function SplitPage() {
  const editor = useCan('EDITOR');
  const { data: trip } = useTrip();
  const [page, setPage] = useState(1);
  const overview = useTripQuery<SettlementOverview>('/settlements');
  const shared = useTripQuery<Page<Expense>>('/expenses', { type: 'SHARED', status: 'ACTIVE', page });
  const add = <Button asChild variant="accent"><Link to="../expenses/new?type=SHARED"><Plus />Add shared expense</Link></Button>;
  return (
    <>
      <PageHeader title="Split Expenses" actions={editor && add}>What each person paid for the group, and what their part of it was.</PageHeader>
      <Loaded query={overview}>{(o) => (
        <Card className="mb-5 p-0 md:p-0">
          <div className="overflow-x-auto"><table className="w-full max-sm:text-sm max-sm:[&_td]:px-1.5 max-sm:[&_th]:px-1.5 max-sm:[&_:is(td,th):first-child]:pl-4 max-sm:[&_:is(td,th):last-child]:pr-4">
            <thead><tr className="border-b"><th className={cn(th, 'pl-4 md:pl-5')}>Traveler</th><th className={cn(th, 'text-right')}>Paid</th><th className={cn(th, 'text-right')}>Own part</th><th className={cn(th, 'pr-4 text-right md:pr-5')}>Balance now</th></tr></thead>
            <tbody>{o.balances.map((b) => (
              <tr key={b.memberId} className="border-b last:border-0"><td className={cn(td, 'pl-4 font-medium text-navy-900 md:pl-5')}>{b.displayName}{!b.active && <span className="font-normal text-muted"> (left)</span>}</td><td className={cn(td, 'text-right whitespace-nowrap')}>{money(b.paid, o.currency)}</td><td className={cn(td, 'text-right whitespace-nowrap')}>{money(b.share, o.currency)}</td>
                <td className={cn(td, 'pr-4 text-right md:pr-5')}>{Number(b.net) === 0 ? <span className="text-muted">Settled</span> : Number(b.net) > 0 ? <span className="text-good">gets <span className="whitespace-nowrap">{money(b.receivable, o.currency)}</span></span> : <span className="text-bad">owes <span className="whitespace-nowrap">{money(b.owes, o.currency)}</span></span>}</td></tr>
            ))}</tbody>
          </table></div>
          <p className="border-t px-4 py-3 text-sm text-muted md:px-5">Balances include repayments. <Link to="../settlements" className="text-navy-900 underline underline-offset-4">Settle up</Link></p>
        </Card>
      )}</Loaded>
      <h2 className="mb-3 text-xl">Shared expenses</h2>
      <Loaded query={shared}>{(d) => <Card className="p-0 md:p-0">{d.items.length ? <ExpenseList items={d.items} base={trip?.baseCurrency ?? 'THB'} to="../expenses/" /> : <Empty title="Nothing shared yet" action={editor && add}>Add a hotel, a dinner or train tickets and choose who takes part.</Empty>}<Pager {...d} onPage={setPage} /></Card>}</Loaded>
    </>
  );
}
