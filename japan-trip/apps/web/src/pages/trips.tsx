import { hasRole, type InvitationPreview, type Trip } from '@jtrip/shared-types';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { useQuery } from '@tanstack/react-query';
import { Copy, EllipsisVertical, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { DuplicateForm, TripForm } from '@/components/trip-form';
import { useImage } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Badge, Card, Empty, Loaded, Meter, PageHeader } from '@/components/ui/display';
import { api } from '@/lib/api';
import { useTrips, useWrite } from '@/lib/queries';
import { dateRange, label, money } from '@/lib/utils';

export function Trips() {
  const trips = useTrips();
  const navigate = useNavigate();
  const [form, setForm] = useState<{ mode: 'new' } | { mode: 'edit' | 'copy'; trip: Trip } | null>(null);
  const [archived, setArchived] = useState(false);
  const invitations = useQuery({ queryKey: ['invitations'], queryFn: () => api<InvitationPreview[]>('/invitations') });
  const answer = useWrite(({ id, accept }: { id: string; accept: boolean }) => api<{ tripId: string } | undefined>(`/invitations/by-id/${id}/${accept ? 'accept' : 'reject'}`, { method: 'POST' }), (r) => { if (r) void navigate(`/trips/${r.tripId}/dashboard`); });
  const close = () => setForm(null);
  const create = <Button write variant="accent" onClick={() => setForm({ mode: 'new' })}><Plus />New trip</Button>;
  return (
    <>
      <PageHeader title="My Trips" actions={create} />
      {invitations.data?.map((i) => (
        <Card key={i.id} className="mb-4 flex flex-wrap items-center gap-4 border-navy-500">
          <p className="min-w-60 flex-1"><strong className="text-navy-900">{i.invitedBy}</strong> invited you to <strong className="text-navy-900">{i.tripName}</strong> as {label(i.role).toLowerCase()}<span className="block text-sm text-muted">{i.destination}, {dateRange(i.startDate, i.endDate)}</span></p>
          <span className="flex gap-2"><Button write variant="outline" disabled={answer.isPending} onClick={() => answer.mutate({ id: i.id, accept: false })}>Decline</Button><Button write busy={answer.isPending} onClick={() => answer.mutate({ id: i.id, accept: true })}>Join trip</Button></span>
        </Card>
      ))}
      <Loaded query={trips}>{(all) => {
        const shown = all.filter((t) => archived || t.status !== 'ARCHIVED');
        const hidden = all.length - all.filter((t) => t.status !== 'ARCHIVED').length;
        return (
          <>
            {all.length === 0 && <Card><Empty title="No trips yet" action={create}>Create your first trip with its dates and budget. You can invite the others afterwards.</Empty></Card>}
            <ul className="grid gap-4 xl:grid-cols-2">{shown.map((t) => <li key={t.id}><TripTicket trip={t} onEdit={() => setForm({ mode: 'edit', trip: t })} onCopy={() => setForm({ mode: 'copy', trip: t })} /></li>)}</ul>
            {hidden > 0 && <Button variant="ghost" className="mt-4" onClick={() => setArchived(!archived)}>{archived ? 'Hide archived trips' : `Show archived trips (${hidden})`}</Button>}
          </>
        );
      }}</Loaded>
      <Dialog open={form !== null} onClose={close} title={form?.mode === 'edit' ? 'Edit trip' : form?.mode === 'copy' ? 'Copy trip' : 'New trip'} description={form?.mode === 'copy' ? 'Copies the settings, categories, payment methods and budgets. Travelers and expenses stay in the original.' : undefined}>
        {form?.mode === 'copy' ? <DuplicateForm trip={form.trip} onDone={(t) => { close(); toast.success('Trip copied'); void navigate(`/trips/${t.id}/dashboard`); }} />
          : form && <TripForm {...(form.mode === 'edit' ? { trip: form.trip } : {})} onDone={(t) => { close(); toast.success(form.mode === 'edit' ? 'Changes saved' : 'Trip created'); if (form.mode === 'new') void navigate(`/trips/${t.id}/dashboard`); }} />}
      </Dialog>
    </>
  );
}

function TripTicket({ trip: t, onEdit, onCopy }: { trip: Trip; onEdit: () => void; onCopy: () => void }) {
  const cover = useImage(t.hasCover ? `/trips/${t.id}/cover` : null, t.updatedAt);
  const used = Number(t.totalBudget) > 0 ? String((Number(t.spent) / Number(t.totalBudget)) * 100) : null;
  const month = new Date(`${t.startDate}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  return (
    <article className="ticket relative grid h-full grid-cols-[7rem_1fr] bg-white">
      <div className="relative grid place-items-center overflow-hidden border-r border-dashed border-navy-200 bg-navy-900 text-white">
        {cover ? <img src={cover} alt="" className="absolute inset-0 size-full object-cover" /> : <span aria-hidden className="grid size-[4.75rem] place-items-center rounded-full bg-hinomaru text-center font-display leading-none font-black"><span><span className="block text-3xl">{Number(t.startDate.slice(8))}</span><span className="text-sm">{month}</span></span></span>}
      </div>
      <div className="flex min-w-0 flex-col p-4">
        <div className="flex items-start justify-between gap-2">
          <h2 className="min-w-0 text-xl leading-tight font-black"><Link to={`/trips/${t.id}/dashboard`} className="after:absolute after:inset-0">{t.name}</Link></h2>
          <Menu.Root>
            <Menu.Trigger asChild><Button variant="ghost" size="icon" className="relative z-10 -mt-2 -mr-2" aria-label={`Actions for ${t.name}`}><EllipsisVertical /></Button></Menu.Trigger>
            <Menu.Portal><Menu.Content align="end" className="z-50 min-w-44 rounded-lg border bg-white p-1 shadow-xl">
              {hasRole(t.myRole, 'ADMIN') && <Menu.Item onSelect={onEdit} className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 outline-none data-highlighted:bg-navy-50"><Pencil className="size-4" />Edit</Menu.Item>}
              <Menu.Item onSelect={onCopy} className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 outline-none data-highlighted:bg-navy-50"><Copy className="size-4" />Copy</Menu.Item>
            </Menu.Content></Menu.Portal>
          </Menu.Root>
        </div>
        <p className="text-sm text-muted">{t.destination}, {t.country}</p>
        <p className="mt-2 text-sm">{dateRange(t.startDate, t.endDate)}, {t.days} {t.days === 1 ? 'day' : 'days'}</p>
        <div className="mt-2 flex flex-wrap gap-1.5"><Badge tone={t.status === 'ACTIVE' ? 'good' : 'neutral'}>{label(t.status)}</Badge><Badge>{label(t.myRole)}</Badge><Badge>{t.memberCount} {t.memberCount === 1 ? 'traveler' : 'travelers'}</Badge></div>
        <div className="mt-auto pt-4">
          <p className="mb-1.5 flex flex-wrap justify-between gap-x-3 text-sm"><span className="font-medium text-navy-900">{money(t.spent, t.baseCurrency)} spent</span><span className="text-muted">{used ? `of ${money(t.totalBudget, t.baseCurrency)}` : 'No budget set'}</span></p>
          {used && <Meter value={used} />}
        </div>
      </div>
    </article>
  );
}
