import type { Expense, Page } from '@jtrip/shared-types';
import { keepPreviousData } from '@tanstack/react-query';
import { Paperclip, Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { CategoryIcon, FilterBar, useFilters } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Badge, Card, Empty, Loaded, PageHeader, Pager, td, th } from '@/components/ui/display';
import { Input, Select } from '@/components/ui/field';
import { useCan, usePaymentMethods, useTrip, useTripQuery } from '@/lib/queries';
import { cn, fullDate, money, shortDate } from '@/lib/utils';

export function Expenses() {
  const { params, values, set } = useFilters();
  const { data: trip } = useTrip();
  const { data: methods } = usePaymentMethods();
  const editor = useCan('EDITOR');
  const page = Number(params.get('page')) || 1;
  const [sort, order] = (params.get('sort') ?? 'date.desc').split('.') as [string, string];
  const status = params.get('status') ?? '';
  const search = params.get('search') ?? '';
  const [text, setText] = useState(search);
  useEffect(() => {
    if (text === search) return;
    const t = setTimeout(() => set({ search: text }), 300);
    return () => clearTimeout(t);
  });
  const q = useTripQuery<Page<Expense>>('/expenses', { ...values, page, sort, order, search, status: status || 'ACTIVE', paymentMethodId: params.get('paymentMethodId') ?? '' }, { placeholderData: keepPreviousData });
  const filtered = [...params.keys()].some((k) => k !== 'sort' && k !== 'page');
  return (
    <>
      <PageHeader title="Expenses" actions={editor && <Button asChild variant="accent"><Link to="new"><Plus />Add expense</Link></Button>}>Shared expenses, and the personal ones only you can see.</PageHeader>
      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-[1fr_11rem_11rem_11rem]">
        <div className="relative col-span-2 md:col-span-1"><Input label="Search" hideLabel type="search" placeholder="Search name or notes" value={text} onChange={(e) => setText(e.target.value)} className="pl-9" /><Search aria-hidden className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted md:top-3" /></div>
        <Select label="Payment method" hideLabel value={params.get('paymentMethodId') ?? ''} onChange={(e) => set({ paymentMethodId: e.target.value })}><option value="">Any payment</option>{methods?.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
        <Select label="Sort" hideLabel value={`${sort}.${order}`} onChange={(e) => set({ sort: e.target.value })}><option value="date.desc">Newest first</option><option value="date.asc">Oldest first</option><option value="amount.desc">Highest amount</option><option value="amount.asc">Lowest amount</option><option value="name.asc">Name</option><option value="created.desc">Last added</option></Select>
        <Select label="Status" hideLabel wrap="max-md:col-span-2" value={status} onChange={(e) => set({ status: e.target.value })}><option value="">Active</option><option value="VOIDED">Void</option></Select>
      </div>
      <FilterBar />
      <Loaded query={q}>{(d) => (
        <Card className={cn('p-0 md:p-0', q.isPlaceholderData && 'opacity-60')}>
          {d.items.length === 0 ? (filtered ? <Empty title="Nothing matches">Change or clear the filters to see more expenses.</Empty>
            : <Empty title="No expenses yet" action={editor && <Button asChild><Link to="new"><Plus />Add expense</Link></Button>}>Record flights, meals and tickets here. The app converts and splits them for you.</Empty>)
            : <ExpenseList items={d.items} base={trip?.baseCurrency ?? 'THB'} />}
          <Pager {...d} onPage={(p) => set({ page: String(p) })} />
        </Card>
      )}</Loaded>
    </>
  );
}

/** A table on wide screens, two-line rows on phones. */
export function ExpenseList({ items, base, to = '' }: { items: Expense[]; base: Expense['currency']; to?: string }) {
  const badges = (e: Expense) => <>{e.kind === 'REFUND' && <Badge tone="good">Refund</Badge>}{e.status === 'VOIDED' && <Badge tone="bad">Void</Badge>}{Number(e.refundedAmount) > 0 && <Badge>Refunded</Badge>}{e.type === 'PERSONAL' && <Badge>Personal</Badge>}</>;
  return (
    <>
      <ul className="divide-y md:hidden">{items.map((e) => (
        <li key={e.id}><Link to={`${to}${e.id}`} className="flex items-center gap-3 px-4 py-3 active:bg-navy-50">
          <CategoryIcon name={e.categoryIcon} />
          <span className="min-w-0 flex-1"><span className="block truncate font-medium text-navy-900">{e.name}</span><span className="block truncate text-sm text-muted">{shortDate(e.expenseDate)}, {e.paidByName}</span><span className="flex gap-1 not-empty:mt-1">{badges(e)}</span></span>
          <span className="text-right"><span className="block font-medium text-navy-900">{money(e.baseAmount, base)}</span>{e.currency !== base && <span className="block text-sm text-muted">{money(e.amount, e.currency)}</span>}</span>
        </Link></li>
      ))}</ul>
      <div className="overflow-x-auto max-md:hidden"><table className="w-full">
        <thead><tr className="border-b"><th className={cn(th, 'pl-5')}>Expense</th><th className={th}>Date</th><th className={th}>Paid by</th><th className={cn(th, 'max-xl:hidden')}>Payment</th><th className={cn(th, 'text-right')}>Paid</th><th className={cn(th, 'text-right')}>In {base}</th><th className={cn(th, 'pr-5 text-right')}>My share</th></tr></thead>
        <tbody>{items.map((e) => (
          <tr key={e.id} className="relative border-b last:border-0 hover:bg-navy-50">
            <td className={cn(td, 'pl-5')}><span className="flex items-center gap-3"><CategoryIcon name={e.categoryIcon} /><span><Link to={`${to}${e.id}`} className="font-medium text-navy-900 after:absolute after:inset-0">{e.name}</Link><span className="flex flex-wrap items-center gap-1.5 text-sm text-muted">{e.categoryName}{badges(e)}{e.attachmentCount > 0 && <span className="flex items-center" title={`${e.attachmentCount} receipt files`}><Paperclip className="size-3.5" aria-hidden />{e.attachmentCount}</span>}</span></span></span></td>
            <td className={cn(td, 'whitespace-nowrap')} title={fullDate(e.expenseDate)}>{shortDate(e.expenseDate)}</td><td className={td}>{e.paidByName}</td><td className={cn(td, 'max-xl:hidden')}>{e.paymentMethodName}</td>
            <td className={cn(td, 'text-right whitespace-nowrap')}>{money(e.amount, e.currency)}</td><td className={cn(td, 'text-right font-medium whitespace-nowrap text-navy-900')}>{money(e.baseAmount, base)}</td><td className={cn(td, 'pr-5 text-right whitespace-nowrap')}>{Number(e.myShare) ? money(e.myShare, base) : '–'}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </>
  );
}
