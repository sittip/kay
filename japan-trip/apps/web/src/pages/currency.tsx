import { convert, invertRate } from '@jtrip/financial-engine';
import { CURRENCIES, type Currency, type RateQuote, type RateRow } from '@jtrip/shared-types';
import { createRateSchema, rate as rateSchema } from '@jtrip/validation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Lock, LockOpen } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { z } from 'zod';
import { CurrencyOptions } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Badge, Card, Loaded, PageHeader, td, th } from '@/components/ui/display';
import { Checkbox, FormError, Input, MoneyInput, Select } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/form';
import { useCan, useTrip, useWrite } from '@/lib/queries';
import { fullDate, money, plainRate, today } from '@/lib/utils';

export function CurrencyPage() {
  const { tripId } = useParams();
  return tripId ? <WithTrip /> : <Converter from="JPY" to="THB" />;
}
function WithTrip() {
  const trip = useTrip();
  return <Loaded query={trip}>{(t) => <Converter key={t.id} from={t.localCurrency} to={t.baseCurrency === t.localCurrency ? (t.localCurrency === 'JPY' ? 'THB' : 'JPY') : t.baseCurrency} tripId={t.id} />}</Loaded>;
}

function Converter({ from, to, tripId }: { from: Currency; to: Currency; tripId?: string }) {
  const [pair, setPair] = useState({ from, to });
  const [amount, setAmount] = useState('1000');
  const [date, setDate] = useState(today());
  const [manual, setManual] = useState('');
  const same = pair.from === pair.to;
  const query = { from: pair.from, to: pair.to, ...(tripId ? { tripId } : {}) };
  const quote = useQuery({ queryKey: ['rates', pair.from, pair.to, date, tripId], queryFn: () => api<RateQuote>('/currency/rates', { query: { ...query, date } }), enabled: !same && !!date, retry: false });
  const history = useQuery({ queryKey: ['rates', 'history', pair.from, pair.to, tripId], queryFn: () => api<RateRow[]>('/currency/rates/history', { query }), enabled: !same });
  const ok = rateSchema.safeParse(manual).success;
  const rate = same ? '1' : ok ? manual : quote.data?.rate;
  const valid = /^\d{1,10}(\.\d{1,2})?$/.test(amount);
  return (
    <>
      <PageHeader title="Currency Converter" />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card className="space-y-4">
          <div className="grid grid-cols-[1fr_7.5rem] gap-3"><MoneyInput label="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} className="font-display text-xl font-bold md:text-xl" error={amount && !valid ? 'Enter an amount, for example 1200' : undefined} /><Select label="From" value={pair.from} onChange={(e) => { setPair({ ...pair, from: e.target.value as Currency }); setManual(''); }}><CurrencyOptions short first={[from, to]} /></Select></div>
          <div className="flex items-end justify-between gap-3">
            <p aria-live="polite" className="min-w-0 pb-1"><span className="text-sm text-muted">Equals</span><strong className="block truncate font-display text-3xl font-black text-navy-900">{valid && rate ? money(convert(amount, rate, pair.to), pair.to) : '–'}</strong></p>
            <span className="flex items-end gap-2"><Button variant="outline" size="icon" aria-label="Swap currencies" onClick={() => { setPair({ from: pair.to, to: pair.from }); setManual(''); }}><ArrowLeftRight /></Button><Select label="To" wrap="w-[7.5rem]" value={pair.to} onChange={(e) => { setPair({ ...pair, to: e.target.value as Currency }); setManual(''); }}><CurrencyOptions short first={[to, from]} /></Select></span>
          </div>
          {!same && <div className="grid grid-cols-2 gap-3 border-t pt-4">
            <Input label="Rate of" type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
            <MoneyInput label="Try another rate" placeholder={plainRate(quote.data?.rate)} value={manual} onChange={(e) => setManual(e.target.value)} error={manual && !ok ? 'Enter a rate, for example 0.215' : undefined} />
            <p className="col-span-2 text-sm text-muted">{ok ? `1 ${pair.from} = ${plainRate(manual)} ${pair.to}, your own rate` : quote.data ? `1 ${pair.from} = ${plainRate(quote.data.rate)} ${pair.to}, and 1 ${pair.to} = ${plainRate(invertRate(quote.data.rate))} ${pair.from}. ${{ TRIP: 'Your trip rate', API: `Market rate of ${fullDate(quote.data.date)}`, MANUAL: `Entered for ${fullDate(quote.data.date)}`, BASE: '' }[quote.data.source]}` : quote.isError ? quote.error.message : 'Looking up the rate'}</p>
          </div>}
        </Card>
        {tripId && <TripRate />}
      </div>
      {!same && <section className="mt-6"><h2 className="mb-3 text-xl">Rate history, {pair.from} to {pair.to}</h2>
        <Loaded query={history}>{(rows) => <Card className="p-0 md:p-0">{rows.length === 0 ? <p className="px-4 py-8 text-center text-muted">No rates stored for these currencies yet.</p> : <div className="max-h-96 overflow-auto"><table className="w-full"><thead className="sticky top-0 bg-white"><tr className="border-b"><th className={`${th} pl-4`}>Date</th><th className={th}>1 {pair.from} in {pair.to}</th><th className={th}>Source</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} className="border-b last:border-0"><td className={`${td} pl-4 whitespace-nowrap`}>{fullDate(r.date)}</td><td className={`${td} font-medium text-navy-900`}>{plainRate(r.rate)}</td><td className={td}>{r.source === 'API' ? 'Market' : r.source === 'TRIP' ? 'Trip rate' : 'Entered'}{r.createdByName && <span className="text-muted"> by {r.createdByName}</span>}</td></tr>)}</tbody></table></div>}</Card>}</Loaded>
      </section>}
      {tripId && !same && <AddRate key={pair.from + pair.to} tripId={tripId} from={pair.from} to={pair.to} />}
    </>
  );
}

const tripRateForm = z.object({ rate: rateSchema.optional(), locked: z.boolean() });
export function TripRate() {
  const { data: t } = useTrip();
  const admin = useCan('ADMIN');
  if (!t || t.baseCurrency === t.localCurrency) return null;
  return (
    <Card>
      <h2 className="flex flex-wrap items-center gap-2 text-lg">Trip rate{t.rateLocked ? <Badge><Lock className="mr-1 size-3" />Locked</Badge> : t.exchangeRate ? <Badge><LockOpen className="mr-1 size-3" />Not locked</Badge> : null}</h2>
      <p className="mt-1 text-muted">{t.exchangeRate ? <>1 {t.localCurrency} = <strong className="text-navy-900">{plainRate(t.exchangeRate)} {t.baseCurrency}</strong>. New {CURRENCIES[t.localCurrency].name} expenses use it.</> : `Not set. ${t.localCurrency} expenses use the market rate of their date.`} Recorded expenses keep their own rate.</p>
      {admin && <TripRateForm key={`${t.exchangeRate}${t.rateLocked}`} trip={t} />}
    </Card>
  );
}
function TripRateForm({ trip: t }: { trip: NonNullable<ReturnType<typeof useTrip>['data']> }) {
  const f = useForm(tripRateForm, { rate: plainRate(t.exchangeRate), locked: t.rateLocked });
  const save = useWrite((v: object) => api(`/trips/${t.id}/exchange-rate`, { method: 'PUT', body: v }), 'Trip rate saved', { quiet: true });
  const fixed = t.rateLocked && f.values.locked;
  return (
    <form noValidate className="mt-4 space-y-3" onSubmit={f.submit((v) => save.mutateAsync(v))}>
      <MoneyInput label={`${t.baseCurrency} for 1 ${t.localCurrency}`} placeholder="0.215" disabled={fixed || t.rateLocked} {...f.field('rate')} hint={t.rateLocked ? 'Unlock and save first to change it' : undefined} />
      <Checkbox label="Lock the rate" hint="Nobody can use another rate for new expenses in this currency" checked={f.values.locked} onChange={(e) => f.set({ locked: e.target.checked })} />
      <FormError>{f.failure}</FormError>
      <div className="flex flex-wrap gap-2"><Button type="submit" write busy={f.busy} disabled={f.values.locked && !f.values.rate}>Save rate</Button>{!t.rateLocked && <Button write variant="outline" busy={save.isPending && !f.busy} onClick={() => save.mutate({ useMarketRate: true, locked: f.values.locked }, { onError: (e) => f.set({ rate: f.values.rate, note: e.message }) })}>Use today’s market rate</Button>}</div>
      {f.values.note && <FormError>{f.values.note}</FormError>}
    </form>
  );
}
function AddRate({ tripId, from, to }: { tripId: string; from: Currency; to: Currency }) {
  const editor = useCan('EDITOR');
  const f = useForm(createRateSchema, { tripId, from, to, rate: '', date: today() });
  const save = useWrite((v: object) => api('/currency/rates', { method: 'POST', body: v }), 'Rate added', { quiet: true });
  if (!editor) return null;
  return (
    <Card className="mt-4"><h2 className="text-lg">Add a rate for a date</h2><p className="mb-3 text-muted">For example the rate of your exchange shop. It applies to this trip only.</p>
      <form noValidate className="grid items-start gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); f.set({ rate: '' }); })}>
        <MoneyInput label={`${to} for 1 ${from}`} {...f.field('rate')} /><Input label="Date" type="date" {...f.field('date')} /><Button type="submit" write busy={f.busy} className="sm:mt-6">Add rate</Button>
        <div className="empty:hidden sm:col-span-3"><FormError>{f.failure}</FormError></div>
      </form>
    </Card>
  );
}
