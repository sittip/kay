import { subtract } from '@jtrip/financial-engine';
import type { Attachment, ExpenseDetail } from '@jtrip/shared-types';
import { refundExpenseSchema, updateTransportSchema } from '@jtrip/validation';
import { TRANSPORT_MODES } from '@jtrip/shared-types';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, FileText, Paperclip, Pencil, Trash2, Undo2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { useImage } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton, Dialog } from '@/components/ui/dialog';
import { Badge, Card, Loaded } from '@/components/ui/display';
import { FormError, Input, MoneyInput, Select, Textarea } from '@/components/ui/field';
import { api, download } from '@/lib/api';
import { useForm } from '@/lib/form';
import { asForm, fitUpload } from '@/lib/image';
import { useCan, useTrip, useWrite } from '@/lib/queries';
import { dateTime, fullDate, label, money, plainAmount, plainRate, today } from '@/lib/utils';
import { modeLabel } from './transport-labels';

export function ExpenseView() {
  const { expenseId, tripId } = useParams();
  const navigate = useNavigate();
  const { data: trip } = useTrip();
  const editor = useCan('EDITOR');
  const [dialog, setDialog] = useState<'refund' | 'route' | null>(null);
  const q = useQuery({ queryKey: ['expense', expenseId], queryFn: () => api<ExpenseDetail>(`/expenses/${expenseId}`) });
  const remove = useWrite(() => api(`/expenses/${expenseId}`, { method: 'DELETE' }), 'Expense deleted', { quiet: true });
  const cancel = useWrite((reason: string) => api(`/expenses/${expenseId}/void`, { method: 'POST', body: { reason } }), 'Expense voided', { quiet: true });
  const base = trip?.baseCurrency ?? 'THB';
  return (
    <div className="mx-auto max-w-3xl">
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-3"><Link to={`/trips/${tripId}/expenses`}><ArrowLeft />Expenses</Link></Button>
      <Loaded query={q}>{(e) => {
        const change = editor && e.canEdit && e.status === 'ACTIVE';
        const left = subtract(e.amount, e.refundedAmount);
        return (
          <div className="space-y-4">
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <h1 className="text-2xl font-black break-words">{e.name}</h1>
                  <p className="text-muted">{e.categoryName}, {fullDate(e.expenseDate)}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5"><Badge>{label(e.type)}</Badge>{e.kind === 'REFUND' && <Badge tone="good">Refund</Badge>}{e.status === 'VOIDED' && <Badge tone="bad">Void: {e.voidReason}</Badge>}</div>
                </div>
                <div className="sm:text-right"><p className="font-display text-3xl font-black text-navy-900">{money(e.baseAmount, base)}</p>{e.currency !== base && <p className="text-muted">{money(e.amount, e.currency)} at {plainRate(e.exchangeRate)}</p>}</div>
              </div>
              {change && (
                <div className="mt-5 flex flex-wrap gap-2">
                  {e.kind === 'EXPENSE' && <Button asChild variant="outline"><Link to="edit"><Pencil />Edit</Link></Button>}
                  {e.kind === 'EXPENSE' && Number(left) > 0 && <Button write variant="outline" onClick={() => setDialog('refund')}><Undo2 />Refund</Button>}
                  <ConfirmButton variant="outline" title="Void this expense?" description="It no longer counts, but stays in the list with your reason. Use this for a cancelled booking." reason="Reason" action="Void expense" confirm={(r) => cancel.mutateAsync(r)}>Void</ConfirmButton>
                  <ConfirmButton title="Delete this expense?" description="Use this for something entered by mistake. Totals, shares and cash are corrected." action="Delete expense" confirm={async () => { await remove.mutateAsync(); void navigate(`/trips/${tripId}/expenses`, { replace: true }); }}><Trash2 />Delete</ConfirmButton>
                </div>
              )}
            </Card>
            <div className="grid gap-4 md:grid-cols-2">
              <Card><h2 className="mb-3 text-lg">Payment</h2><dl className="space-y-2">
                <Line k="Paid by">{e.paidByName}</Line><Line k="Method">{e.paymentMethodName}</Line>
                {e.currency !== base && <Line k="Rate">{plainRate(e.exchangeRate)} <span className="text-muted">({{ BASE: 'same currency', TRIP: 'trip rate', MANUAL: 'entered', API: 'market' }[e.rateSource]})</span></Line>}
                {trip && e.currency !== trip.localCurrency && Number(e.localAmount) !== 0 && <Line k={`In ${trip.localCurrency}`}>{money(e.localAmount, trip.localCurrency)}</Line>}
                {Number(e.refundedAmount) > 0 && <Line k="Refunded">{money(e.refundedAmount, e.currency)}</Line>}
                {e.refundOfId && <Line k="Refund of"><Link className="underline" to={`/trips/${tripId}/expenses/${e.refundOfId}`}>Original expense</Link></Line>}
                <Line k="Added by">{e.createdByName}, {dateTime(e.createdAt)}</Line>
              </dl>{e.notes && <p className="mt-4 border-t pt-3 whitespace-pre-wrap">{e.notes}</p>}</Card>
              <Card><h2 className="mb-3 text-lg">{e.type === 'PERSONAL' ? 'For' : { EQUAL: 'Split equally', CUSTOM: 'Split by amount', PERCENTAGE: 'Split by percent', INDIVIDUAL: 'For' }[e.splitMethod]}</h2>
                <ul className="space-y-2">{e.splits.map((s) => <li key={s.memberId} className="flex justify-between gap-3"><span>{s.displayName}{e.splitMethod === 'PERCENTAGE' && s.percentage && <span className="text-muted"> {plainRate(s.percentage)}%</span>}</span><span className="text-right"><span className="font-medium text-navy-900">{money(s.baseAmount, base)}</span>{e.currency !== base && <span className="block text-sm text-muted">{money(s.amount, e.currency)}</span>}</span></li>)}</ul>
              </Card>
            </div>
            {e.transport && <Card className="flex items-start justify-between gap-3"><div><h2 className="mb-1 text-lg">{modeLabel[e.transport.mode]}</h2><p>{[e.transport.origin, e.transport.destination].filter(Boolean).join(' to ') || 'No route'}{e.transport.provider && <span className="text-muted">, {e.transport.provider}</span>}</p></div>{change && <Button write variant="outline" size="sm" onClick={() => setDialog('route')}><Pencil />Edit route</Button>}</Card>}
            {e.refunds.length > 0 && <Card><h2 className="mb-2 text-lg">Refunds</h2><ul className="space-y-2">{e.refunds.map((r) => <li key={r.id} className="flex justify-between gap-3"><Link className="underline" to={`/trips/${tripId}/expenses/${r.id}`}>{fullDate(r.expenseDate)}</Link><span>{money(r.amount, e.currency)}{r.status === 'VOIDED' && ' (void)'}</span></li>)}</ul></Card>}
            <Receipts expense={e} canChange={change} />
            <Dialog open={dialog === 'refund'} onClose={() => setDialog(null)} title="Record a refund" description={`Up to ${money(left, e.currency)}. Everyone gets back their part, at the rate of the original expense.`}><RefundForm e={e} left={left} onDone={() => setDialog(null)} /></Dialog>
            {e.transport && <Dialog open={dialog === 'route'} onClose={() => setDialog(null)} title="Edit route"><RouteForm t={e.transport} onDone={() => setDialog(null)} /></Dialog>}
          </div>
        );
      }}</Loaded>
    </div>
  );
}
const Line = ({ k, children }: { k: string; children: ReactNode }) => <div className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="text-right">{children}</dd></div>;

function RefundForm({ e, left, onDone }: { e: ExpenseDetail; left: string; onDone: () => void }) {
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const f = useForm(refundExpenseSchema, { amount: plainAmount(left), expenseDate: today(), notes: '', clientRequestId });
  const save = useWrite((v: object) => api(`/expenses/${e.id}/refund`, { method: 'POST', body: v }), 'Refund recorded', { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <MoneyInput label={`Amount refunded, ${e.currency}`} {...f.field('amount')} /><Input label="Date" type="date" {...f.field('expenseDate')} /><Textarea label="Notes" {...f.field('notes')} />
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>Record refund</Button></div>
    </form>
  );
}
function RouteForm({ t, onDone }: { t: NonNullable<ExpenseDetail['transport']>; onDone: () => void }) {
  const f = useForm(updateTransportSchema, { mode: t.mode, provider: t.provider ?? '', origin: t.origin ?? '', destination: t.destination ?? '' });
  const save = useWrite((v: object) => api(`/transport/${t.id}`, { method: 'PATCH', body: v }), 'Route saved', { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <Select label="Transport" {...f.field('mode')}>{TRANSPORT_MODES.map((m) => <option key={m} value={m}>{modeLabel[m]}</option>)}</Select>
      <Input label="Company or pass" {...f.field('provider')} /><Input label="From" {...f.field('origin')} /><Input label="To" {...f.field('destination')} />
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>Save route</Button></div>
    </form>
  );
}

function Receipts({ expense: e, canChange }: { expense: ExpenseDetail; canChange: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<Attachment | null>(null);
  const image = useImage(open?.mimeType.startsWith('image/') ? `/attachments/${open.id}` : null);
  const add = useWrite(async (files: File[]) => { for (const file of files) await api(`/expenses/${e.id}/attachments`, { method: 'POST', body: asForm(await fitUpload(file)) }); }, 'Receipt added');
  const remove = useWrite((id: string) => api(`/attachments/${id}`, { method: 'DELETE' }), 'File deleted', { quiet: true });
  const view = (a: Attachment) => (a.mimeType.startsWith('image/') ? setOpen(a) : void download(`/attachments/${a.id}`).catch((err: Error) => toast.error(err.message)));
  if (!canChange && !e.attachments.length) return null;
  return (
    <Card>
      <div className="flex items-center justify-between gap-3"><h2 className="text-lg">Receipts</h2>
        {canChange && <><input ref={input} type="file" multiple hidden aria-label="Receipt files" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(x) => { const files = [...(x.target.files ?? [])]; x.target.value = ''; if (files.length) add.mutate(files); }} /><Button write variant="outline" size="sm" busy={add.isPending} onClick={() => input.current?.click()}><Paperclip />Add files</Button></>}</div>
      {e.attachments.length ? <ul className="mt-3 divide-y">{e.attachments.map((a) => (
        <li key={a.id} className="flex items-center gap-2 py-1.5"><button type="button" onClick={() => view(a)} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left text-navy-900 underline underline-offset-4"><FileText className="size-4 shrink-0" /><span className="truncate">{a.fileName}</span></button><span className="text-sm text-muted">{Math.max(1, Math.round(a.sizeBytes / 1024))} KB</span>
          {canChange && <ConfirmButton variant="ghost" size="icon" aria-label={`Delete ${a.fileName}`} title={`Delete ${a.fileName}?`} description="The file cannot be restored." action="Delete file" confirm={() => remove.mutateAsync(a.id)}><Trash2 /></ConfirmButton>}</li>
      ))}</ul> : <p className="mt-1 text-muted">Add photos or PDF files, up to 4 MB each.</p>}
      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.fileName ?? ''} className="sm:max-w-3xl">{image ? <img src={image} alt={`Receipt ${open?.fileName}`} className="mx-auto max-h-[70dvh]" /> : <p className="py-12 text-center text-muted">Loading</p>}</Dialog>
    </Card>
  );
}
