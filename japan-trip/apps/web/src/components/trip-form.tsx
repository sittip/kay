import type { Trip } from '@jtrip/shared-types';
import { createTripSchema, duplicateTripSchema } from '@jtrip/validation';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useForm } from '@/lib/form';
import { useWrite } from '@/lib/queries';
import { label, plainAmount } from '@/lib/utils';
import { CurrencyOptions } from './shared';
import { Button } from './ui/button';
import { FormError, Input, MoneyInput, Select, Textarea } from './ui/field';

export function TripForm({ trip, onDone }: { trip?: Trip; onDone: (t: Trip) => void }) {
  const { user } = useAuth();
  const f = useForm(createTripSchema, {
    name: trip?.name ?? '', destination: trip?.destination ?? '', country: trip?.country ?? 'Japan', startDate: trip?.startDate ?? '', endDate: trip?.endDate ?? '',
    baseCurrency: trip?.baseCurrency ?? user?.preferredCurrency ?? 'THB', localCurrency: trip?.localCurrency ?? 'JPY', totalBudget: plainAmount(trip?.totalBudget), description: trip?.description ?? '', status: trip?.status ?? 'PLANNING',
  });
  const save = useWrite((v: object) => api<Trip>(trip ? `/trips/${trip.id}` : '/trips', { method: trip ? 'PATCH' : 'POST', body: v }), onDone, { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit((v) => save.mutateAsync(v))}>
      <Input label="Trip name" placeholder="Tokyo and Hakone" {...f.field('name')} />
      <div className="grid grid-cols-2 gap-3">
        <Input label="Destination" placeholder="Tokyo" {...f.field('destination')} />
        <Input label="Country" {...f.field('country')} />
        <Input label="First day" type="date" {...f.field('startDate')} />
        <Input label="Last day" type="date" min={f.values.startDate} {...f.field('endDate')} />
        <Select label="Budget currency" {...f.field('baseCurrency')}><CurrencyOptions first={['THB']} /></Select>
        <Select label="Local currency" {...f.field('localCurrency')}><CurrencyOptions first={['JPY']} /></Select>
        <MoneyInput label={`Total budget, ${f.values.baseCurrency}`} placeholder="60000" {...f.field('totalBudget')} />
        <Select label="Status" {...f.field('status')}>{['PLANNING', 'ACTIVE', 'COMPLETED', 'ARCHIVED'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</Select>
      </div>
      {f.values.status === 'ARCHIVED' && <p className="text-sm text-muted">An archived trip can be read, but not changed until you set another status.</p>}
      <Textarea label="Description" {...f.field('description')} />
      <FormError>{f.failure}</FormError>
      <div className="flex justify-end"><Button type="submit" write busy={f.busy} className="max-sm:w-full">{trip ? 'Save changes' : 'Create trip'}</Button></div>
    </form>
  );
}
export function DuplicateForm({ trip, onDone }: { trip: Trip; onDone: (t: Trip) => void }) {
  const f = useForm(duplicateTripSchema, { name: `${trip.name} (copy)`.slice(0, 120), startDate: '' });
  const save = useWrite((v: object) => api<Trip>(`/trips/${trip.id}/duplicate`, { method: 'POST', body: v }), onDone, { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit((v) => save.mutateAsync(v))}>
      <Input label="Name" {...f.field('name')} />
      <Input label="New first day" type="date" hint={`The copy also lasts ${trip.days} ${trip.days === 1 ? 'day' : 'days'}`} {...f.field('startDate')} />
      <FormError>{f.failure}</FormError>
      <div className="flex justify-end"><Button type="submit" write busy={f.busy}>Copy trip</Button></div>
    </form>
  );
}
