import { FinancialError, shoppingItem } from '@jtrip/financial-engine';
import type { ShoppingItem, ShoppingOverview } from '@jtrip/shared-types';
import { purchaseItemSchema, shoppingItemSchema } from '@jtrip/validation';
import { Pencil, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { z } from 'zod';
import { CurrencyOptions } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton, Dialog } from '@/components/ui/dialog';
import { Badge, Card, Empty, Loaded, PageHeader } from '@/components/ui/display';
import { Checkbox, FormError, Input, MoneyInput, Select } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/form';
import { useCan, usePaymentMethods, useTrip, useTripId, useTripQuery, useWallets, useWrite } from '@/lib/queries';
import { money, plainAmount, plainRate, today } from '@/lib/utils';

export function Shopping() {
  const q = useTripQuery<ShoppingOverview>('/shopping');
  const { data: trip } = useTrip();
  const editor = useCan('EDITOR');
  const [form, setForm] = useState<ShoppingItem | 'new' | null>(null);
  const [buying, setBuying] = useState<ShoppingItem | null>(null);
  const remove = useWrite((id: string) => api(`/shopping/${id}`, { method: 'DELETE' }), 'Item deleted', { quiet: true });
  const base = trip?.baseCurrency ?? 'THB';
  const add = <Button write variant="accent" onClick={() => setForm('new')}><Plus />Add item</Button>;
  return (
    <>
      <PageHeader title="Shopping Calculator" actions={editor && add}>Work out the real price with tax, discount and tax-free. Only you see this list until you buy something.</PageHeader>
      <Loaded query={q}>{(o) => o.items.length === 0 ? <Card><Empty title="Your list is empty" action={editor && add}>Add what you want to buy to see the total in {base} before you pay.</Empty></Card> : (
        <div className="grid items-start gap-4 lg:grid-cols-[1fr_19rem]">
          <Card className="p-0 md:p-0"><ul className="divide-y">{o.items.map((i) => (
            <li key={i.id} className="px-4 py-3 md:px-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><p className="font-medium break-words text-navy-900">{i.productName}{i.quantity > 1 && ` × ${i.quantity}`}</p><p className="text-sm text-muted">{[i.store, `${money(i.unitPrice, i.currency)} each`, i.discountType !== 'NONE' && `${money(i.discountTotal, i.currency)} off`, i.taxFree ? 'tax-free' : `${money(i.taxAmount, i.currency)} tax`].filter(Boolean).join(', ')}</p></div>
                <p className="text-right"><span className="block font-medium text-navy-900">{money(i.finalPrice, i.currency)}</span>{i.currency !== base && <span className="block text-sm text-muted">{money(i.baseAmount, base)}</span>}</p>
              </div>
              <div className="mt-2 flex items-center gap-2">{i.status === 'PURCHASED' ? <><Badge tone="good">Bought</Badge>{i.expenseId && <Link className="text-sm underline underline-offset-4" to={`../expenses/${i.expenseId}`}>See the expense</Link>}</> : editor && <><Button write size="sm" variant="outline" onClick={() => setBuying(i)}><ShoppingBag />Bought it</Button><Button write size="sm" variant="ghost" onClick={() => setForm(i)} aria-label={`Edit ${i.productName}`}><Pencil />Edit</Button><ConfirmButton size="sm" variant="ghost" aria-label={`Delete ${i.productName}`} title={`Delete ${i.productName}?`} description="It is removed from your list." action="Delete item" confirm={() => remove.mutateAsync(i.id)}><Trash2 />Delete</ConfirmButton></>}</div>
            </li>
          ))}</ul></Card>
          <Card className="lg:sticky lg:top-20"><h2 className="mb-3 text-lg">Total</h2>
            {o.totals.map((t) => <dl key={t.currency} className="mb-3 space-y-1.5 border-b pb-3"><Row k="Prices" v={money(t.productTotal, t.currency)} />{Number(t.discountTotal) > 0 && <Row k="Discount" v={`−${money(t.discountTotal, t.currency)}`} />}<Row k="Tax included" v={money(t.taxAmount, t.currency)} /><Row k={`To pay in ${t.currency}`} v={money(t.finalPrice, t.currency)} strong /></dl>)}
            <dl className="space-y-1.5"><Row k={`Everything in ${base}`} v={money(o.listedBase, base)} strong />
              {o.budget && <><Row k="Shopping budget left" v={money(o.budget.remaining, base)} /><Row k="Still on the list" v={money(o.budget.listed, base)} /><Row k="Left after the list" v={money(o.budget.remainingAfterList, base)} strong bad={o.budget.remainingAfterList.startsWith('-')} /></>}</dl>
          </Card>
        </div>
      )}</Loaded>
      <Dialog open={!!form} onClose={() => setForm(null)} title={form === 'new' ? 'Add item' : 'Edit item'}>{form && <ItemForm item={form === 'new' ? null : form} onDone={() => setForm(null)} />}</Dialog>
      <Dialog open={!!buying} onClose={() => setBuying(null)} title={`Bought ${buying?.productName ?? ''}`} description="This adds a personal expense in the Shopping category.">{buying && <BuyForm item={buying} onDone={() => setBuying(null)} />}</Dialog>
    </>
  );
}
const Row = ({ k, v, strong, bad }: { k: string; v: string; strong?: boolean; bad?: boolean }) => <div className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className={`${strong ? 'font-medium' : ''} ${bad ? 'text-bad' : 'text-navy-900'}`}>{v}</dd></div>;

function ItemForm({ item: i, onDone }: { item: ShoppingItem | null; onDone: () => void }) {
  const tripId = useTripId();
  const { data: trip } = useTrip();
  const f = useForm(shoppingItemSchema, {
    productName: i?.productName ?? '', store: i?.store ?? '', quantity: String(i?.quantity ?? 1), unitPrice: plainAmount(i?.unitPrice), discountType: i?.discountType ?? 'NONE', discountValue: i ? plainAmount(i.discountValue) : '',
    taxRate: i ? plainRate(i.taxRate) || '0' : '10', priceIncludesTax: i?.priceIncludesTax ?? true, taxFree: i?.taxFree ?? false, currency: i?.currency ?? trip?.localCurrency ?? 'JPY', exchangeRate: '',
  }, (v) => ({ ...v, quantity: Number(v.quantity) }));
  const save = useWrite((v: object) => api(i ? `/shopping/${i.id}` : `/trips/${tripId}/shopping`, { method: i ? 'PATCH' : 'POST', body: v }), i ? 'Item saved' : 'Item added', { quiet: true });
  const parsed = shoppingItemSchema.safeParse({ ...f.values, productName: 'x', quantity: Number(f.values.quantity), discountValue: f.values.discountValue || undefined, exchangeRate: undefined });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <Input label="Product" {...f.field('productName')} />
      <div className="grid grid-cols-2 gap-3">
        <Input label="Shop" placeholder="Don Quijote" {...f.field('store')} /><Input label="Quantity" inputMode="numeric" {...f.field('quantity')} />
        <MoneyInput label="Price for one" {...f.field('unitPrice')} /><Select label="Currency" {...f.field('currency')}><CurrencyOptions first={trip ? [trip.localCurrency, trip.baseCurrency] : []} /></Select>
        <Select label="Discount" {...f.field('discountType')}><option value="NONE">None</option><option value="PERCENT">Percent</option><option value="AMOUNT">Amount off the total</option></Select>
        {f.values.discountType !== 'NONE' && <MoneyInput label={f.values.discountType === 'PERCENT' ? 'Discount, %' : `Discount, ${f.values.currency}`} {...f.field('discountValue')} />}
        <Select label="Consumption tax" {...f.field('taxRate')}><option value="10">10%</option><option value="8">8% (food and drink)</option><option value="0">None</option>{!['10', '8', '0'].includes(f.values.taxRate) && <option value={f.values.taxRate}>{f.values.taxRate}%</option>}</Select>
        {trip && f.values.currency !== trip.baseCurrency && !(trip.rateLocked && f.values.currency === trip.localCurrency) && <MoneyInput label={`Rate, ${trip.baseCurrency} for 1 ${f.values.currency}`} placeholder={i && i.currency === f.values.currency ? plainRate(i.exchangeRate) : trip.exchangeRate && f.values.currency === trip.localCurrency ? plainRate(trip.exchangeRate) : 'Market rate'} {...f.field('exchangeRate')} />}
      </div>
      <Checkbox label="The price includes tax" checked={f.values.priceIncludesTax} onChange={(e) => f.set({ priceIncludesTax: e.target.checked })} />
      <Checkbox label="Tax-free purchase" hint="Takes the tax off the price" checked={f.values.taxFree} onChange={(e) => f.set({ taxFree: e.target.checked })} />
      {parsed.success && <Preview v={parsed.data} />}
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>{i ? 'Save item' : 'Add item'}</Button></div>
    </form>
  );
}
function Preview({ v }: { v: z.output<typeof shoppingItemSchema> }) {
  let r: ReturnType<typeof shoppingItem>;
  try { r = shoppingItem(v); } catch (e) { return <p className="text-sm text-bad">{e instanceof FinancialError ? e.message : ''}</p>; }
  return <p role="status" className="flex flex-wrap items-baseline justify-between gap-x-4 rounded-md bg-navy-50 px-3 py-2"><span className="text-muted">You pay</span><strong className="font-display text-xl text-navy-900">{money(r.finalPrice, v.currency)}</strong></p>;
}
function BuyForm({ item, onDone }: { item: ShoppingItem; onDone: () => void }) {
  const { data: methods } = usePaymentMethods();
  const { data: wallets } = useWallets();
  const f = useForm(purchaseItemSchema, { expenseDate: today(), paymentMethodId: '', walletId: '' }, (v) => ({ ...v, walletId: v.walletId || null }));
  const save = useWrite((v: object) => api(`/shopping/${item.id}/purchase`, { method: 'POST', body: v }), 'Added to your expenses', { quiet: true });
  const cash = methods?.find((m) => m.id === f.values.paymentMethodId)?.type === 'CASH';
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <p className="font-display text-2xl font-black text-navy-900">{money(item.finalPrice, item.currency)}</p>
      <Input label="Date" type="date" {...f.field('expenseDate')} />
      <Select label="Paid with" {...f.field('paymentMethodId')} onChange={(e) => f.set({ paymentMethodId: e.target.value, walletId: '' })}><option value="" disabled>Choose</option>{methods?.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
      {cash && <Select label="Take from wallet" {...f.field('walletId')}><option value="">Not tracked</option>{wallets?.filter((w) => w.currency === item.currency && (w.isShared || w.isMine)).map((w) => <option key={w.id} value={w.id}>{w.name}, {money(w.balance, w.currency)}</option>)}</Select>}
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>Add expense</Button></div>
    </form>
  );
}
