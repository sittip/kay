import type { SettlementOverview, Transfer } from '@jtrip/shared-types';
import { createSettlementSchema } from '@jtrip/validation';
import { ArrowRight, Check } from 'lucide-react';
import { useState } from 'react';
import { CurrencyOptions } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton, Dialog } from '@/components/ui/dialog';
import { Badge, Card, Empty, Loaded, PageHeader } from '@/components/ui/display';
import { FormError, Input, MoneyInput, Select, Textarea } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/form';
import { useCan, usePaymentMethods, useTrip, useTripId, useTripQuery, useWrite } from '@/lib/queries';
import { fullDate, money, plainAmount, plainRate, today } from '@/lib/utils';

export function Settlements() {
  const q = useTripQuery<SettlementOverview>('/settlements');
  const { data: trip } = useTrip();
  const editor = useCan('EDITOR');
  const admin = useCan('ADMIN');
  const [form, setForm] = useState<Partial<Transfer> | null>(null);
  const confirm = useWrite((id: string) => api(`/settlements/${id}/confirm`, { method: 'POST' }), 'Repayment confirmed');
  const cancel = useWrite((id: string) => api(`/settlements/${id}/cancel`, { method: 'POST' }), 'Repayment cancelled', { quiet: true });
  const me = trip?.myMemberId;
  return (
    <>
      <PageHeader title="Settlements" actions={editor && Number(q.data?.outstanding) > 0 && <Button write variant="accent" onClick={() => setForm({})}>Record repayment</Button>}>Who should pay whom, with as few payments as possible.</PageHeader>
      <Loaded query={q}>{(o) => {
        const name = (id: string) => (id === me ? 'You' : o.balances.find((b) => b.memberId === id)?.displayName ?? '');
        return (
          <div className="space-y-5">
            <Card className="p-0 md:p-0">
              {o.suggestions.length === 0 ? <Empty title={o.history.some((h) => h.status === 'PENDING') ? 'Waiting for confirmation' : 'Everyone is settled'}>{o.history.some((h) => h.status === 'PENDING') ? 'The repayments below settle everything once they are confirmed.' : 'New shared expenses show up here as repayments.'}</Empty> : (
                <ul className="divide-y">{o.suggestions.map((s) => (
                  <li key={s.fromMemberId + s.toMemberId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 md:px-5">
                    <span className="flex min-w-52 flex-1 items-center gap-2 font-medium text-navy-900">{name(s.fromMemberId)}<ArrowRight className="size-4 text-hinomaru" aria-label="pays" />{name(s.toMemberId)}</span>
                    <span className="font-display text-xl font-black text-navy-900">{money(s.amount, o.currency)}</span>
                    {editor && (admin || s.fromMemberId === me || s.toMemberId === me) && <Button write variant="outline" size="sm" className="ml-auto" onClick={() => setForm(s)}>Mark as paid</Button>}
                  </li>
                ))}</ul>
              )}
            </Card>
            {o.history.length > 0 && <section><h2 className="mb-3 text-xl">History</h2><Card className="p-0 md:p-0"><ul className="divide-y">{o.history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 md:px-5">
                <span className="min-w-52 flex-1"><span className="font-medium text-navy-900">{h.fromName} paid {h.toName}</span><span className="block text-sm text-muted">{fullDate(h.settledOn)}{h.currency !== o.currency && `, ${money(h.amount, h.currency)} at ${plainRate(h.exchangeRate)}`}{h.notes && `. ${h.notes}`}</span></span>
                <span className="font-medium text-navy-900">{money(h.baseAmount, o.currency)}</span>
                <Badge tone={h.status === 'COMPLETED' ? 'good' : h.status === 'PENDING' ? 'warn' : 'neutral'}>{{ COMPLETED: 'Received', PENDING: 'Waiting for confirmation', CANCELLED: 'Cancelled' }[h.status]}</Badge>
                {editor && (h.canConfirm || h.canCancel) && <span className="flex gap-2">{h.canConfirm && <Button write size="sm" busy={confirm.isPending && confirm.variables === h.id} onClick={() => confirm.mutate(h.id)}><Check />Confirm</Button>}{h.canCancel && <ConfirmButton size="sm" title="Cancel this repayment?" description="The amount counts as owed again." action="Cancel repayment" confirm={() => cancel.mutateAsync(h.id)}>Cancel</ConfirmButton>}</span>}
              </li>
            ))}</ul></Card></section>}
            <Dialog open={!!form} onClose={() => setForm(null)} title="Record repayment" description="When you paid, the other person confirms it. When you received it, it counts at once.">{form && <RepaymentForm initial={form} o={o} onDone={() => setForm(null)} />}</Dialog>
          </div>
        );
      }}</Loaded>
    </>
  );
}

function RepaymentForm({ initial, o, onDone }: { initial: Partial<Transfer>; o: SettlementOverview; onDone: () => void }) {
  const tripId = useTripId();
  const { data: trip } = useTrip();
  const { data: methods } = usePaymentMethods();
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const f = useForm(createSettlementSchema, { fromMemberId: initial.fromMemberId ?? '', toMemberId: initial.toMemberId ?? '', amount: plainAmount(initial.amount), currency: o.currency, exchangeRate: '', settledOn: today(), paymentMethodId: '', notes: '', clientRequestId });
  const save = useWrite((v: object) => api(`/trips/${tripId}/settlements`, { method: 'POST', body: v }), 'Repayment recorded', { quiet: true });
  const people = (skip: string) => <><option value="" disabled>Choose</option>{o.balances.filter((b) => b.memberId !== skip).map((b) => <option key={b.memberId} value={b.memberId}>{b.displayName}</option>)}</>;
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <div className="grid grid-cols-2 gap-3">
        <Select label="Who paid" {...f.field('fromMemberId')}>{people(f.values.toMemberId)}</Select><Select label="Who received it" {...f.field('toMemberId')}>{people(f.values.fromMemberId)}</Select>
        <MoneyInput label="Amount" {...f.field('amount')} />
        <Select label="Currency" {...f.field('currency')} onChange={(e) => f.set({ currency: e.target.value, amount: e.target.value === o.currency ? plainAmount(initial.amount) : '', exchangeRate: '' })}><CurrencyOptions first={[o.currency, ...(trip ? [trip.localCurrency] : [])]} /></Select>
        {f.values.currency !== o.currency && <MoneyInput wrap="col-span-2" label={`Rate, ${o.currency} for 1 ${f.values.currency}`} hint="Leave empty to use the trip or market rate" {...f.field('exchangeRate')} />}
        <Input label="Date" type="date" {...f.field('settledOn')} />
        <Select label="Paid with" {...f.field('paymentMethodId')}><option value="">Not specified</option>{methods?.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
      </div>
      <Textarea label="Notes" {...f.field('notes')} />
      <FormError>{f.failure}</FormError>
      <div className="flex justify-end"><Button type="submit" write busy={f.busy}>Record repayment</Button></div>
    </form>
  );
}
