import { impliedRate } from '@jtrip/financial-engine';
import type { CashTransaction, Currency, Wallet } from '@jtrip/shared-types';
import { cashExchangeSchema, cashMovementSchema, createWalletSchema } from '@jtrip/validation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Minus, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { CurrencyOptions } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton, Dialog } from '@/components/ui/dialog';
import { Badge, Card, Empty, Loaded, PageHeader } from '@/components/ui/display';
import { Checkbox, FormError, Input, MoneyInput, Select, Textarea } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/form';
import { useCan, useTrip, useTripId, useWallets, useWrite } from '@/lib/queries';
import { cn, money, plainRate, shortDate, today } from '@/lib/utils';

type Open = 'new' | 'edit' | 'exchange' | 'DEPOSIT' | 'WITHDRAWAL' | null;
export function Wallets() {
  const q = useWallets();
  const { data: trip } = useTrip();
  const editor = useCan('EDITOR');
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const create = <Button write variant="accent" onClick={() => setOpen('new')}><Plus />New wallet</Button>;
  return (
    <>
      <PageHeader title="Cash Wallet" actions={editor && create}>Cash expenses paid from a wallet lower its balance by themselves. A private wallet is visible to you only.</PageHeader>
      <Loaded query={q}>{(wallets) => {
        const w = wallets.find((x) => x.id === selected) ?? wallets[0];
        if (!w) return <Card><Empty title="No cash tracked yet" action={editor && create}>Create a wallet for your yen and enter how much you start with.</Empty></Card>;
        return (
          <div className="grid items-start gap-4 lg:grid-cols-[20rem_1fr]">
            <ul className="grid gap-2 max-lg:grid-flow-col max-lg:auto-cols-[minmax(13rem,1fr)] max-lg:overflow-x-auto max-lg:pb-1">{wallets.map((x) => (
              <li key={x.id}><button type="button" aria-pressed={x.id === w.id} onClick={() => setSelected(x.id)} className={cn('w-full rounded-lg border bg-white p-4 text-left', x.id === w.id && 'border-navy-900 ring-1 ring-navy-900')}>
                <span className="flex items-center justify-between gap-2"><span className="truncate font-medium text-navy-900">{x.name}</span><Badge>{x.isShared ? 'Shared' : 'Private'}</Badge></span>
                <span className="mt-1 block font-display text-2xl font-black text-navy-900">{money(x.balance, x.currency)}</span>
                <span className="block text-sm text-muted">{trip && x.currency !== trip.baseCurrency && x.baseBalance ? `About ${money(x.baseBalance, trip.baseCurrency)}` : x.ownerName}</span>
              </button></li>
            ))}</ul>
            <Card className="min-w-0">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg">{w.name}</h2>
                {editor && <div className="flex flex-wrap gap-2"><Button write variant="outline" size="sm" onClick={() => setOpen('DEPOSIT')}><Plus />Deposit</Button><Button write variant="outline" size="sm" onClick={() => setOpen('WITHDRAWAL')}><Minus />Withdraw</Button><Button write variant="outline" size="sm" onClick={() => setOpen('exchange')}><ArrowLeftRight />Exchange</Button>{w.isMine && <Button write variant="outline" size="sm" onClick={() => setOpen('edit')}><Pencil />Edit</Button>}</div>}</div>
              <Ledger wallet={w} />
            </Card>
            <Dialog open={open === 'edit'} onClose={close} title="Edit wallet"><EditForm w={w} onDone={() => { close(); setSelected(null); }} /></Dialog>
            <Dialog open={open === 'DEPOSIT' || open === 'WITHDRAWAL'} onClose={close} title={open === 'DEPOSIT' ? `Deposit into ${w.name}` : `Withdraw from ${w.name}`} description={open === 'WITHDRAWAL' ? 'For money that leaves the wallet without being an expense.' : undefined}>{(open === 'DEPOSIT' || open === 'WITHDRAWAL') && <MoveForm w={w} type={open} onDone={close} />}</Dialog>
            <Dialog open={open === 'exchange'} onClose={close} title="Exchange money"><ExchangeForm w={w} wallets={wallets} base={trip?.baseCurrency ?? 'THB'} onDone={close} /></Dialog>
          </div>
        );
      }}</Loaded>
      <Dialog open={open === 'new'} onClose={close} title="New wallet"><NewForm currency={trip?.localCurrency ?? 'JPY'} onDone={(id) => { close(); setSelected(id); }} /></Dialog>
    </>
  );
}

function Ledger({ wallet: w }: { wallet: Wallet }) {
  const tripId = useTripId();
  const editor = useCan('EDITOR');
  const q = useQuery({ queryKey: ['wallet', w.id], queryFn: () => api<CashTransaction[]>(`/wallets/${w.id}/transactions`) });
  const remove = useWrite((id: string) => api(`/cash-transactions/${id}`, { method: 'DELETE' }), 'Entry deleted', { quiet: true });
  return <Loaded query={q}>{(rows) => rows.length === 0 ? <p className="py-8 text-center text-muted">Nothing has moved in this wallet yet.</p> : (
    <ul className="divide-y">{rows.map((t) => (
      <li key={t.id} className="flex items-center gap-3 py-2.5">
        <span className="min-w-0 flex-1"><span className="block truncate font-medium text-navy-900">{t.expenseId ? <Link className="underline underline-offset-4" to={`/trips/${tripId}/expenses/${t.expenseId}`}>{t.description}</Link> : t.description}</span><span className="block text-sm text-muted">{shortDate(t.transactionDate)}{t.counterAmount && t.counterCurrency && `, for ${money(t.counterAmount, t.counterCurrency)}`}{t.notes && `, ${t.notes}`}</span></span>
        <span className="text-right"><span className={cn('block font-medium', t.amount.startsWith('-') ? 'text-ink' : 'text-good')}>{money(t.amount, w.currency, { sign: true })}</span><span className="block text-sm text-muted">{money(t.balanceAfter, w.currency)}</span></span>
        {editor && t.canDelete && <ConfirmButton variant="ghost" size="icon" aria-label={`Delete ${t.description}`} title="Delete this entry?" description={t.type.startsWith('EXCHANGE') ? 'Both sides of the exchange are undone.' : 'The balance is corrected.'} action="Delete entry" confirm={() => remove.mutateAsync(t.id)}><Trash2 /></ConfirmButton>}
      </li>
    ))}</ul>
  )}</Loaded>;
}

function NewForm({ currency, onDone }: { currency: Currency; onDone: (id: string) => void }) {
  const tripId = useTripId();
  const f = useForm(createWalletSchema, { name: '', currency, initialBalance: '', isShared: false, date: today() });
  const save = useWrite((v: object) => api<Wallet>(`/trips/${tripId}/wallets`, { method: 'POST', body: v }), 'Wallet created', { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => onDone((await save.mutateAsync(v)).id))}>
      <Input label="Name" placeholder="Yen in my pocket" {...f.field('name')} />
      <div className="grid grid-cols-2 gap-3"><Select label="Currency" {...f.field('currency')}><CurrencyOptions first={[currency]} /></Select><MoneyInput label="Starting balance" placeholder="0" {...f.field('initialBalance')} /></div>
      <Input label="Date" type="date" {...f.field('date')} />
      <Checkbox label="Share with the group" hint="Everyone in the trip sees it, and editors can pay from it" checked={f.values.isShared} onChange={(e) => f.set({ isShared: e.target.checked })} />
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>Create wallet</Button></div>
    </form>
  );
}
function EditForm({ w, onDone }: { w: Wallet; onDone: () => void }) {
  const f = useForm(createWalletSchema.pick({ name: true, isShared: true }), { name: w.name, isShared: w.isShared });
  const save = useWrite((v: object) => api(`/wallets/${w.id}`, { method: 'PATCH', body: v }), 'Wallet saved', { quiet: true });
  const remove = useWrite(() => api(`/wallets/${w.id}`, { method: 'DELETE' }), 'Wallet deleted', { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <Input label="Name" {...f.field('name')} /><Checkbox label="Share with the group" checked={f.values.isShared} onChange={(e) => f.set({ isShared: e.target.checked })} />
      <FormError>{f.failure}</FormError>
      <div className="flex justify-end gap-2"><ConfirmButton title={`Delete ${w.name}?`} description="Only an empty wallet can be deleted." action="Delete wallet" confirm={async () => { await remove.mutateAsync(); onDone(); }}>Delete</ConfirmButton><Button type="submit" write busy={f.busy}>Save wallet</Button></div>
    </form>
  );
}
function MoveForm({ w, type, onDone }: { w: Wallet; type: 'DEPOSIT' | 'WITHDRAWAL'; onDone: () => void }) {
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const f = useForm(cashMovementSchema, { type, amount: '', date: today(), notes: '', clientRequestId });
  const save = useWrite((v: object) => api(`/wallets/${w.id}/transactions`, { method: 'POST', body: v }), type === 'DEPOSIT' ? 'Deposit recorded' : 'Withdrawal recorded', { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <div className="grid grid-cols-2 gap-3"><MoneyInput label={`Amount, ${w.currency}`} {...f.field('amount')} /><Input label="Date" type="date" {...f.field('date')} /></div><Textarea label="Notes" {...f.field('notes')} />
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>{type === 'DEPOSIT' ? 'Deposit' : 'Withdraw'}</Button></div>
    </form>
  );
}
function ExchangeForm({ w, wallets, base, onDone }: { w: Wallet; wallets: Wallet[]; base: Currency; onDone: () => void }) {
  const tripId = useTripId();
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const f = useForm(cashExchangeSchema, { toWalletId: w.id, toAmount: '', fromWalletId: '', fromCurrency: base === w.currency ? (base === 'JPY' ? 'THB' : 'JPY') : base, fromAmount: '', date: today(), notes: '', clientRequestId });
  const save = useWrite((v: object) => api(`/trips/${tripId}/wallets/exchange`, { method: 'POST', body: v }), 'Exchange recorded', { quiet: true });
  const v = f.values;
  const to = wallets.find((x) => x.id === v.toWalletId) ?? w;
  const from = wallets.find((x) => x.id === v.fromWalletId)?.currency ?? v.fromCurrency;
  const rate = Number(v.toAmount) > 0 && Number(v.fromAmount) > 0 ? impliedRate(v.fromAmount, v.toAmount) : null;
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (x) => { await save.mutateAsync(x); onDone(); })}>
      <Select label="Money comes from" {...f.field('fromWalletId')}><option value="">Outside the app, such as a bank</option>{wallets.filter((x) => x.id !== v.toWalletId).map((x) => <option key={x.id} value={x.id}>{x.name}, {money(x.balance, x.currency)}</option>)}</Select>
      <div className="grid grid-cols-2 gap-3">{!v.fromWalletId && <Select label="Currency you paid with" {...f.field('fromCurrency')}><CurrencyOptions first={[base]} /></Select>}<MoneyInput wrap={v.fromWalletId ? 'col-span-2' : ''} label={`You paid, ${from}`} {...f.field('fromAmount')} />
        <Select label="Goes into" {...f.field('toWalletId')}>{wallets.filter((x) => x.id !== v.fromWalletId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select><MoneyInput label={`You received, ${to.currency}`} {...f.field('toAmount')} /></div>
      {rate && <p role="status" className="rounded-md bg-navy-50 px-3 py-2">Your rate: 1 {to.currency} = <strong>{plainRate(rate)} {from}</strong></p>}
      <Input label="Date" type="date" {...f.field('date')} /><Textarea label="Notes" {...f.field('notes')} />
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>Record exchange</Button></div>
    </form>
  );
}
