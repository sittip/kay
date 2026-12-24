import { convert, FinancialError, splitExpense, type SplitShare } from '@jtrip/financial-engine';
import { TRANSPORT_MODES, type ExpenseDetail, type Member, type RateQuote, type Trip, type Wallet, type Category, type PaymentMethod } from '@jtrip/shared-types';
import { createExpenseSchema, createTransportSchema, updateExpenseSchema } from '@jtrip/validation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import type { z } from 'zod';
import { CurrencyOptions } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Card, Loaded, PageHeader } from '@/components/ui/display';
import { Checkbox, FormError, Input, MoneyInput, Segmented, Select, Textarea } from '@/components/ui/field';
import { api, ApiFailure } from '@/lib/api';
import { useForm } from '@/lib/form';
import { useCategories, useMembers, usePaymentMethods, useTrip, useTripId, useWallets, useWrite } from '@/lib/queries';
import { modeLabel } from './transport-labels';
import { money, plainAmount, plainRate, today } from '@/lib/utils';

interface Participant { memberId: string; amount?: string; percentage?: string }

export function ExpenseEditor() {
  const { expenseId } = useParams();
  const transport = useLocation().pathname.endsWith('/transport/new');
  const trip = useTrip();
  const members = useMembers();
  const categories = useCategories();
  const methods = usePaymentMethods();
  const wallets = useWallets();
  const expense = useQuery({ queryKey: ['expense', expenseId], queryFn: () => api<ExpenseDetail>(`/expenses/${expenseId}`), enabled: !!expenseId, refetchOnWindowFocus: false });
  const parts = [trip, members, categories, methods, wallets, ...(expenseId ? [expense] : [])] as (typeof trip)[];
  const pending = parts.find((q) => q.data === undefined);
  return (
    <div className="mx-auto max-w-2xl">
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-3"><Link to={expenseId ? `../expenses/${expenseId}` : transport ? '../transport' : '../expenses'} relative="route"><ArrowLeft />Back</Link></Button>
      <PageHeader title={expenseId ? 'Edit expense' : transport ? 'Add transport' : 'Add expense'} />
      {pending ? <Loaded query={pending}>{() => null}</Loaded>
        : <Form key={expense.data?.version ?? 0} trip={trip.data!} members={members.data!} categories={categories.data!} methods={methods.data!} wallets={wallets.data!} expense={expenseId ? expense.data : undefined} transport={transport} reload={() => void expense.refetch()} />}
    </div>
  );
}

function Form({ trip, members, categories, methods, wallets, expense: e, transport, reload }: { trip: Trip; members: Member[]; categories: Category[]; methods: PaymentMethod[]; wallets: Wallet[]; expense?: ExpenseDetail | undefined; transport: boolean; reload: () => void }) {
  const tripId = useTripId();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // The same id on every retry of this form: a lost answer never records the expense twice.
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const [conflict, setConflict] = useState(false);
  const active = members.filter((m) => m.status === 'ACTIVE');
  const shared = params.get('type') === 'SHARED' || (params.get('type') !== 'PERSONAL' && active.length > 1);
  const day = today();
  const schema = (transport ? createTransportSchema : e ? updateExpenseSchema : createExpenseSchema) as z.ZodType<Record<string, unknown>>;

  const f = useForm(schema, {
    name: e?.name ?? '', expenseDate: e?.expenseDate ?? (day < trip.startDate || day > trip.endDate ? (trip.status === 'PLANNING' ? day : trip.startDate) : day),
    amount: plainAmount(e?.amount), currency: e?.currency ?? trip.localCurrency, exchangeRate: '', paidBy: e?.paidBy ?? trip.myMemberId, paymentMethodId: e?.paymentMethodId ?? methods[0]?.id, walletId: e?.walletId ?? '',
    type: e?.type ?? (shared ? 'SHARED' : 'PERSONAL'), splitMethod: e && e.splitMethod !== 'INDIVIDUAL' ? e.splitMethod : 'EQUAL', notes: e?.notes ?? '',
    participants: (e?.type === 'SHARED' ? e.splits.map((s) => ({ memberId: s.memberId, amount: plainAmount(s.amount), percentage: s.percentage ? plainRate(s.percentage) : '' })) : active.map((m) => ({ memberId: m.id }))) as Participant[],
    ...(transport ? { mode: params.get('mode') ?? 'JR_TRAIN', provider: '', origin: '', destination: '' } : { categoryId: e?.categoryId ?? params.get('categoryId') ?? '' }),
    ...(e ? { version: e.version } : { clientRequestId }),
  }, (v) => ({
    ...v, walletId: v.walletId || null,
    participants: v.type === 'PERSONAL' ? [] : (v.participants as Participant[]).map((p) => ({ memberId: p.memberId, ...(v.splitMethod === 'CUSTOM' ? { amount: p.amount ?? '' } : {}), ...(v.splitMethod === 'PERCENTAGE' ? { percentage: p.percentage ?? '' } : {}) })),
  }));
  const v = f.values as { amount: string; currency: Trip['baseCurrency']; exchangeRate: string; expenseDate: string; paidBy: string; paymentMethodId: string; walletId: string; type: 'PERSONAL' | 'SHARED'; splitMethod: 'EQUAL' | 'CUSTOM' | 'PERCENTAGE'; participants: Participant[]; mode: string };

  const foreign = v.currency !== trip.baseCurrency;
  const kept = e && e.currency === v.currency ? e.exchangeRate : null;
  const locked = foreign && v.currency === trip.localCurrency && trip.rateLocked && !!trip.exchangeRate;
  const quote = useQuery({
    queryKey: ['rates', v.currency, trip.baseCurrency, v.expenseDate, tripId], enabled: foreign && !kept && !!v.expenseDate, retry: false,
    queryFn: () => api<RateQuote>('/currency/rates', { query: { from: v.currency, to: trip.baseCurrency, date: v.expenseDate, tripId } }),
  });
  const rate = !foreign ? '1' : v.exchangeRate || kept || quote.data?.rate || '';
  const total = /^\d+(\.\d+)?$/.test(v.amount) && Number(v.amount) > 0 ? v.amount : null;
  const inBase = total && Number(rate) > 0 ? convert(total, rate, trip.baseCurrency) : null;

  // The same engine as the server, so what is shown here is what will be saved. The server still computes it again.
  let shares: SplitShare[] = [];
  let problem = '';
  if (v.type === 'SHARED' && total && v.participants.length) {
    try {
      shares = splitExpense({ method: v.splitMethod, amount: total, currency: v.currency, baseAmount: inBase ?? '0', baseCurrency: trip.baseCurrency, participants: v.participants.map((p) => ({ memberId: p.memberId, amount: p.amount || '0', percentage: p.percentage || '0' })) });
    } catch (err) {
      problem = err instanceof FinancialError ? err.message : '';
    }
  }

  const method = methods.find((m) => m.id === v.paymentMethodId);
  const usable = wallets.filter((w) => w.currency === v.currency && (w.isShared || w.ownerMemberId === v.paidBy));
  const patch = (p: Partial<typeof v>) => {
    const next = { ...v, ...p };
    const keep = methods.find((m) => m.id === next.paymentMethodId)?.type === 'CASH' && wallets.some((w) => w.id === next.walletId && w.currency === next.currency && (w.isShared || w.ownerMemberId === next.paidBy));
    f.set({ ...p, ...(next.type === 'PERSONAL' && next.paidBy !== trip.myMemberId ? { paidBy: trip.myMemberId } : {}), ...(p.currency ? { exchangeRate: '' } : {}), ...(keep ? {} : { walletId: '' }) });
  };
  const person = (id: string, p: Partial<Participant>) => f.set({ participants: v.participants.map((x) => (x.memberId === id ? { ...x, ...p } : x)) });
  const listed = members.filter((m) => m.status === 'ACTIVE' || v.participants.some((p) => p.memberId === m.id));

  const save = useWrite((body: object) => api<ExpenseDetail>(e ? `/expenses/${e.id}` : transport ? `/trips/${tripId}/transport` : `/trips/${tripId}/expenses`, { method: e ? 'PATCH' : 'POST', body }), (r) => {
    toast.success(e ? 'Expense saved' : transport ? 'Transport added' : 'Expense added');
    void navigate(`/trips/${tripId}/expenses/${r.id}`, { replace: true });
  }, { quiet: true });

  return (
    <form noValidate className="space-y-4" onSubmit={f.submit((body) => save.mutateAsync(body).catch((err: Error) => { if (err instanceof ApiFailure && err.status === 409) setConflict(true); throw err; }))}>
      <Card className="space-y-4">
        {transport && (
          <div className="grid grid-cols-2 gap-3">
            <Select label="Transport" {...f.field('mode')}>{TRANSPORT_MODES.map((m) => <option key={m} value={m}>{modeLabel[m]}</option>)}</Select>
            <Input label="Company or pass" placeholder="JR East" {...f.field('provider')} />
            <Input label="From" placeholder="Narita Airport" {...f.field('origin')} />
            <Input label="To" placeholder="Shinjuku" {...f.field('destination')} />
          </div>
        )}
        <div className="grid grid-cols-[1fr_7.5rem] gap-3">
          <MoneyInput label="Amount" placeholder="1200" className="font-display text-xl font-bold md:text-xl" autoFocus={!e} {...f.field('amount')} />
          <Select label="Currency" {...f.field('currency')} onChange={(x) => patch({ currency: x.target.value as Trip['baseCurrency'] })}><CurrencyOptions short first={[trip.localCurrency, trip.baseCurrency]} /></Select>
        </div>
        {foreign && (
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <MoneyInput label={`Rate, ${trip.baseCurrency} for 1 ${v.currency}`} placeholder={rate ? plainRate(rate) : 'Enter the rate'} disabled={locked && !kept} {...f.field('exchangeRate')}
              hint={kept ? 'Leave empty to keep the saved rate' : locked ? 'Locked in the trip settings' : quote.data ? `Leave empty to use the ${quote.data.source === 'TRIP' ? 'trip rate' : quote.data.source === 'API' ? `market rate of ${quote.data.date}` : 'rate you entered for this date'}` : quote.isFetching ? 'Looking up the rate' : quote.isError ? 'No rate was found for this date. Enter it yourself' : undefined} />
            <p aria-live="polite" className="rounded-md bg-navy-50 px-3 py-2 sm:mt-6"><span className="text-sm text-muted">In {trip.baseCurrency} </span><strong className="block font-display text-xl text-navy-900">{inBase ? money(inBase, trip.baseCurrency) : '–'}</strong></p>
          </div>
        )}
        <Input label={transport ? 'Name (optional)' : 'What was it for?'} placeholder={transport ? 'Made from the route when empty' : 'Dinner in Shibuya'} {...f.field('name')} />
        <div className="grid gap-3 sm:grid-cols-2">
          {!transport && <Select label="Category" {...f.field('categoryId')}><option value="" disabled>Choose a category</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}
          <Input label="Date" type="date" {...f.field('expenseDate')} />
          <Select label="Payment method" {...f.field('paymentMethodId')} onChange={(x) => patch({ paymentMethodId: x.target.value })}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
          {method?.type === 'CASH' && <Select label="Take from wallet" {...f.field('walletId')} hint={usable.length ? undefined : `No ${v.currency} wallet here yet`}><option value="">Not tracked</option>{usable.map((w) => <option key={w.id} value={w.id}>{w.name}, {money(w.balance, w.currency)}</option>)}</Select>}
        </div>
      </Card>

      <Card className="space-y-4">
        <Segmented label="Who is it for?" value={v.type} onChange={(type) => patch({ type })} options={[{ value: 'SHARED', label: 'Shared' }, { value: 'PERSONAL', label: 'Personal' }]} />
        {v.type === 'PERSONAL' ? <p className="text-muted">Paid by you, for you. Nobody else in the trip can see it.</p> : (
          <>
            <Select label="Paid by" {...f.field('paidBy')} onChange={(x) => patch({ paidBy: x.target.value })}>{listed.map((m) => <option key={m.id} value={m.id}>{m.id === trip.myMemberId ? `${m.displayName} (you)` : m.displayName}</option>)}</Select>
            <Segmented label="Split" value={v.splitMethod} onChange={(splitMethod) => patch({ splitMethod })} options={[{ value: 'EQUAL', label: 'Equally' }, { value: 'CUSTOM', label: 'By amount' }, { value: 'PERCENTAGE', label: 'By percent' }]} />
            <ul className="divide-y rounded-md border">{listed.map((m) => {
              const i = v.participants.findIndex((p) => p.memberId === m.id);
              const p = v.participants[i];
              const share = shares.find((s) => s.memberId === m.id);
              return (
                <li key={m.id} className="flex min-h-14 items-center justify-between gap-3 px-3 py-1.5">
                  <Checkbox label={m.displayName} checked={!!p} onChange={() => f.set({ participants: p ? v.participants.filter((x) => x.memberId !== m.id) : [...v.participants, { memberId: m.id }] })} />
                  <span className="flex items-center gap-3 text-right">
                    {p && v.splitMethod === 'CUSTOM' && <MoneyInput hideLabel label={`Amount for ${m.displayName}, ${v.currency}`} className="w-28 text-right" value={p.amount ?? ''} onChange={(x) => person(m.id, { amount: x.target.value })} aria-invalid={f.errors[`participants.${i}.amount`] ? true : undefined} />}
                    {p && v.splitMethod === 'PERCENTAGE' && <span className="flex items-center gap-1"><MoneyInput hideLabel label={`Percent for ${m.displayName}`} className="w-20 text-right" value={p.percentage ?? ''} onChange={(x) => person(m.id, { percentage: x.target.value })} aria-invalid={f.errors[`participants.${i}.percentage`] ? true : undefined} />%</span>}
                    {share && <span className="min-w-20"><span className="block font-medium text-navy-900">{money(share.amount, v.currency)}</span>{foreign && inBase && <span className="block text-sm text-muted">{money(share.baseAmount, trip.baseCurrency)}</span>}</span>}
                  </span>
                </li>
              );
            })}</ul>
            {(f.errors.participants || problem) && <p role="status" className="text-sm text-bad">{f.errors.participants ?? problem}</p>}
          </>
        )}
        <Textarea label="Notes" {...f.field('notes')} />
      </Card>
      <FormError>{f.failure}</FormError>
      {conflict && <Button variant="outline" onClick={reload}>Load the newer version</Button>}
      <div className="flex justify-end"><Button type="submit" write variant="accent" busy={f.busy} className="max-sm:w-full">{e ? 'Save changes' : transport ? 'Add transport' : 'Add expense'}</Button></div>
    </form>
  );
}
