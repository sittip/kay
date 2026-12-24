import { PAYMENT_TYPES, type Category, type PaymentMethod, type Profile, type Trip } from '@jtrip/shared-types';
import { categorySchema, changePasswordSchema, paymentMethodSchema, updateProfileSchema } from '@jtrip/validation';
import { useQuery } from '@tanstack/react-query';
import { ImageUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Activity } from '@/components/activity';
import { InstallButton } from '@/components/pwa';
import { CategoryIcon, CurrencyOptions, useImage } from '@/components/shared';
import { TripForm } from '@/components/trip-form';
import { Button } from '@/components/ui/button';
import { ConfirmButton, Dialog } from '@/components/ui/dialog';
import { Card, Loaded, PageHeader } from '@/components/ui/display';
import { FormError, Input, Select } from '@/components/ui/field';
import { api, refresh } from '@/lib/api';
import { useForm } from '@/lib/form';
import { asForm, fitUpload } from '@/lib/image';
import { useCan, useCategories, usePaymentMethods, useTrip, useTripId, useWrite } from '@/lib/queries';
import { cn, label } from '@/lib/utils';
import { TripRate } from './currency';

export function Settings() {
  const { tripId } = useParams();
  const [tab, setTab] = useState<'trip' | 'account'>(tripId ? 'trip' : 'account');
  return (
    <>
      <PageHeader title="Settings" />
      {tripId && <div role="tablist" aria-label="Settings" className="mb-5 flex gap-6 border-b">{([['trip', 'This trip'], ['account', 'Your account']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn('-mb-px h-11 border-b-2 border-transparent font-medium text-muted', tab === k && 'border-hinomaru text-navy-900')}>{l}</button>)}</div>}
      {tab === 'trip' && tripId ? <TripSettings /> : <Account />}
    </>
  );
}

function TripSettings() {
  const q = useTrip();
  const navigate = useNavigate();
  const admin = useCan('ADMIN');
  const remove = useWrite(() => api(`/trips/${q.data!.id}`, { method: 'DELETE' }), 'Trip deleted', { quiet: true });
  return <Loaded query={q}>{(t) => (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      {/* The owner can still change the status of an archived trip. */}
      {(t.myRole === 'OWNER' || t.myRole === 'ADMIN') && <Card><h2 className="mb-4 text-lg">Trip details</h2><TripForm key={t.updatedAt} trip={t} onDone={() => toast.success('Changes saved')} /></Card>}
      <div className="space-y-4">
        <Cover trip={t} canChange={admin} />
        <TripRate />
        <Named kind="categories" title="Categories" query={useCategoriesList} />
        <Named kind="payment-methods" title="Payment methods" query={useMethodsList} />
      </div>
      <Card className="lg:col-span-2"><h2 className="text-lg">Activity</h2><p className="mb-2 text-sm text-muted">Every change in this trip. Private items of others are not listed.</p><Activity path="/audit-logs" /></Card>
      {t.myRole === 'OWNER' && <Card className="flex flex-wrap items-center justify-between gap-4 lg:col-span-2"><div><h2 className="text-lg">Delete trip</h2><p className="text-muted">Removes it for all {t.memberCount} travelers. To keep it readable, set its status to Archived instead.</p></div><ConfirmButton title={`Delete ${t.name}?`} description="Nobody will be able to open its expenses, reports and receipts anymore." action="Delete trip" confirm={async () => { await remove.mutateAsync(); void navigate('/trips', { replace: true }); }}><Trash2 />Delete trip</ConfirmButton></Card>}
    </div>
  )}</Loaded>;
}
const useCategoriesList = () => useCategories();
const useMethodsList = () => usePaymentMethods();

function Cover({ trip: t, canChange }: { trip: Trip; canChange: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const url = useImage(t.hasCover ? `/trips/${t.id}/cover` : null, t.updatedAt);
  const save = useWrite(async (file: File) => api(`/trips/${t.id}/cover`, { method: 'PUT', body: asForm(await fitUpload(file)) }), 'Cover saved');
  const remove = useWrite(() => api(`/trips/${t.id}/cover`, { method: 'DELETE' }), 'Cover removed');
  if (!canChange && !t.hasCover) return null;
  return (
    <Card><h2 className="mb-3 text-lg">Cover picture</h2>{url && <img src={url} alt={`Cover of ${t.name}`} className="mb-3 max-h-48 w-full rounded-md object-cover" />}
      {canChange && <div className="flex gap-2"><input ref={input} type="file" hidden aria-label="Cover picture" accept="image/jpeg,image/png,image/webp" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) save.mutate(file); }} /><Button write variant="outline" busy={save.isPending} onClick={() => input.current?.click()}><ImageUp />{t.hasCover ? 'Replace' : 'Choose picture'}</Button>{t.hasCover && <Button write variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>}</div>}
    </Card>
  );
}

type Entry = Category | PaymentMethod;
function Named({ kind, title, query }: { kind: 'categories' | 'payment-methods'; title: string; query: () => ReturnType<typeof useCategories> | ReturnType<typeof usePaymentMethods> }) {
  const tripId = useTripId();
  const q = query() as ReturnType<typeof useQuery<Entry[]>>;
  const admin = useCan('ADMIN');
  const [form, setForm] = useState<Entry | 'new' | null>(null);
  const one = kind === 'categories' ? 'category' : 'payment method';
  const remove = useWrite((id: string) => api(`/trips/${tripId}/${kind}/${id}`, { method: 'DELETE' }), 'Deleted', { quiet: true });
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between"><h2 className="text-lg">{title}</h2>{admin && <Button write variant="outline" size="sm" onClick={() => setForm('new')}><Plus />Add</Button>}</div>
      <Loaded query={q}>{(list) => <ul className="divide-y">{list.map((c) => (
        <li key={c.id} className="flex min-h-11 items-center gap-3 py-1">{'icon' in c && <CategoryIcon name={c.icon} className="size-8" />}<span className="flex-1">{c.name}</span>
          {admin && c.tripId && <><Button write variant="ghost" size="icon" aria-label={`Rename ${c.name}`} onClick={() => setForm(c)}><Pencil /></Button><ConfirmButton variant="ghost" size="icon" aria-label={`Delete ${c.name}`} title={`Delete ${c.name}?`} description={`Expenses that use this ${one} keep it.`} action={`Delete ${one}`} confirm={() => remove.mutateAsync(c.id)}><Trash2 /></ConfirmButton></>}</li>
      ))}</ul>}</Loaded>
      <Dialog open={!!form} onClose={() => setForm(null)} title={form === 'new' ? `New ${one}` : `Edit ${one}`}>{form && <NamedForm kind={kind} entry={form === 'new' ? null : form} onDone={() => setForm(null)} />}</Dialog>
    </Card>
  );
}
function NamedForm({ kind, entry, onDone }: { kind: 'categories' | 'payment-methods'; entry: Entry | null; onDone: () => void }) {
  const tripId = useTripId();
  const method = kind === 'payment-methods';
  const f = useForm(method ? paymentMethodSchema : categorySchema, { name: entry?.name ?? '', ...(method ? { type: entry && 'type' in entry ? entry.type : 'CREDIT_CARD' } : {}) });
  const save = useWrite((v: object) => api(`/trips/${tripId}/${kind}${entry ? `/${entry.id}` : ''}`, { method: entry ? 'PATCH' : 'POST', body: v }), 'Saved', { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <Input label="Name" {...f.field('name')} />{method && <Select label="Kind" {...f.field('type')}>{PAYMENT_TYPES.map((t) => <option key={t} value={t}>{{ IC_CARD: 'IC card', QR_PAYMENT: 'QR payment' }[t as string] ?? label(t)}</option>)}</Select>}
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>Save</Button></div>
    </form>
  );
}

function Account() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Profile>('/users/me') });
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Loaded query={me}>{(p) => <ProfileForm profile={p} />}</Loaded>
      <PasswordForm />
      <Section title="App"><p className="mb-3 text-muted">Japan Trip works in the browser and as an installed app. It needs an internet connection, and keeps no trip data on this device.</p><InstallButton /></Section>
    </div>
  );
}
const Section = ({ title, children }: { title: string; children: ReactNode }) => <Card><h2 className="mb-3 text-lg">{title}</h2>{children}</Card>;
function ProfileForm({ profile: p }: { profile: Profile }) {
  const f = useForm(updateProfileSchema, { displayName: p.displayName, preferredCurrency: p.preferredCurrency });
  // A new session carries the new name to the header.
  const save = useWrite(async (v: object) => { await api('/users/me', { method: 'PATCH', body: v }); await refresh(); }, 'Profile saved', { quiet: true });
  return (
    <Section title="Profile"><form noValidate className="space-y-4" onSubmit={f.submit((v) => save.mutateAsync(v))}>
      <Input label="Email" value={p.email} disabled readOnly /><Input label="Name" {...f.field('displayName')} /><Select label="Preferred currency" {...f.field('preferredCurrency')} hint="Suggested as the budget currency of new trips"><CurrencyOptions /></Select>
      <FormError>{f.failure}</FormError><Button type="submit" write busy={f.busy}>Save profile</Button>
    </form></Section>
  );
}
function PasswordForm() {
  const f = useForm(changePasswordSchema, { currentPassword: '', newPassword: '' });
  return (
    <Section title="Password"><form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await api('/auth/change-password', { method: 'POST', body: v }); f.set({ currentPassword: '', newPassword: '' }); toast.success('Password changed'); })}>
      <Input label="Current password" type="password" autoComplete="current-password" {...f.field('currentPassword')} /><Input label="New password" type="password" autoComplete="new-password" hint="At least 8 characters" {...f.field('newPassword')} />
      <FormError>{f.failure}</FormError><Button type="submit" write busy={f.busy}>Change password</Button>
    </form></Section>
  );
}
