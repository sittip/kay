import type { CreatedInvitation, Invitation, Member } from '@jtrip/shared-types';
import { createInvitationSchema } from '@jtrip/validation';
import { Copy, Share2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Activity } from '@/components/activity';
import { Button } from '@/components/ui/button';
import { ConfirmButton, Dialog } from '@/components/ui/dialog';
import { Badge, Card, Loaded, PageHeader } from '@/components/ui/display';
import { FormError, Input, Segmented, Select } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/form';
import { useCan, useMembers, useTrip, useTripId, useTripQuery, useWrite } from '@/lib/queries';
import { fullDate, label } from '@/lib/utils';

export function Members() {
  const tripId = useTripId();
  const navigate = useNavigate();
  const { data: trip } = useTrip();
  const members = useMembers();
  const admin = useCan('ADMIN');
  const owner = useCan('OWNER');
  const [inviting, setInviting] = useState(false);
  const [viewing, setViewing] = useState<Member | null>(null);
  const role = useWrite(({ id, role }: { id: string; role: string }) => api(`/trips/${tripId}/members/${id}`, { method: 'PATCH', body: { role } }), 'Role changed');
  const remove = useWrite((id: string) => api(`/trips/${tripId}/members/${id}`, { method: 'DELETE' }), undefined, { quiet: true });
  const transfer = useWrite((memberId: string) => api(`/trips/${tripId}/transfer-ownership`, { method: 'POST', body: { memberId } }), 'Ownership transferred', { quiet: true });
  return (
    <>
      <PageHeader title="Members" actions={admin && <Button write variant="accent" onClick={() => setInviting(true)}><UserPlus />Invite</Button>}>Viewers read along. Editors add expenses. Admins also manage budgets and people.</PageHeader>
      <Loaded query={members}>{(list) => (
        <Card className="p-0 md:p-0"><ul className="divide-y">{list.filter((m) => m.status === 'ACTIVE').map((m) => {
          const me = m.id === trip?.myMemberId;
          const manage = m.role !== 'OWNER' && (owner || (admin && m.role !== 'ADMIN')) && !me;
          return (
            <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 md:px-5">
              <span aria-hidden className="grid size-10 place-items-center rounded-full bg-navy-100 font-medium text-navy-900">{m.displayName.charAt(0).toUpperCase()}</span>
              <span className="min-w-40 flex-1"><span className="block font-medium text-navy-900">{m.displayName}{me && ' (you)'}</span><span className="block text-sm break-all text-muted">{m.email}</span></span>
              {manage ? <Select label={`Role of ${m.displayName}`} hideLabel wrap="w-28" value={m.role} disabled={role.isPending} onChange={(e) => role.mutate({ id: m.id, role: e.target.value })}>{(owner ? ['ADMIN', 'EDITOR', 'VIEWER'] : ['EDITOR', 'VIEWER']).map((r) => <option key={r} value={r}>{label(r)}</option>)}</Select> : <Badge>{label(m.role)}</Badge>}
              <span className="flex flex-wrap gap-2">
                <Button variant="ghost" size="sm" onClick={() => setViewing(m)}>Activity</Button>
                {owner && !me && <ConfirmButton size="sm" variant="ghost" title={`Make ${m.displayName} the owner?`} description="You become an admin. Only the new owner can give it back." action="Transfer ownership" confirm={() => transfer.mutateAsync(m.id)}>Make owner</ConfirmButton>}
                {manage && <ConfirmButton size="sm" title={`Remove ${m.displayName}?`} description="They lose access. Their part in past expenses stays. They must be settled first." action="Remove from trip" confirm={async () => { await remove.mutateAsync(m.id); toast.success(`${m.displayName} was removed`); }}>Remove</ConfirmButton>}
                {me && m.role !== 'OWNER' && trip?.status !== 'ARCHIVED' && <ConfirmButton size="sm" title="Leave this trip?" description="You lose access to its expenses. You must be settled first." action="Leave trip" confirm={async () => { await remove.mutateAsync(m.id); void navigate('/trips', { replace: true }); }}>Leave</ConfirmButton>}
              </span>
            </li>
          );
        })}</ul></Card>
      )}</Loaded>
      {admin && <Pending />}
      <Dialog open={inviting} onClose={() => setInviting(false)} title="Invite to this trip"><InviteForm /></Dialog>
      <Dialog open={!!viewing} onClose={() => setViewing(null)} title={`What ${viewing?.displayName ?? ''} did`}>{viewing && <Activity path={`/members/${viewing.id}/activity`} />}</Dialog>
    </>
  );
}

function Pending() {
  const tripId = useTripId();
  const q = useTripQuery<Invitation[]>('/invitations');
  const revoke = useWrite((id: string) => api(`/trips/${tripId}/invitations/${id}`, { method: 'DELETE' }), 'Invitation withdrawn', { quiet: true });
  const open = q.data?.filter((i) => i.status === 'PENDING') ?? [];
  if (!open.length) return null;
  return (
    <section className="mt-6"><h2 className="mb-3 text-xl">Open invitations</h2><Card className="p-0 md:p-0"><ul className="divide-y">{open.map((i) => (
      <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 md:px-5"><span className="min-w-48 flex-1"><span className="block font-medium break-all text-navy-900">{i.email ?? `Link, used ${i.useCount} of ${i.maxUses} times`}</span><span className="block text-sm text-muted">{label(i.role)}, {i.expired ? 'expired' : 'valid until'} {fullDate(i.expiresAt)}</span></span>{i.expired && <Badge tone="warn">Expired</Badge>}
        <ConfirmButton size="sm" title="Withdraw this invitation?" description="The link stops working." action="Withdraw" confirm={() => revoke.mutateAsync(i.id)}>Withdraw</ConfirmButton></li>
    ))}</ul></Card></section>
  );
}

function InviteForm() {
  const tripId = useTripId();
  const [kind, setKind] = useState<'email' | 'link'>('email');
  const [created, setCreated] = useState<CreatedInvitation | null>(null);
  const f = useForm(createInvitationSchema, { email: '', role: 'EDITOR', maxUses: '1', expiresInDays: '7' }, (v) => ({ ...v, email: kind === 'email' ? v.email : undefined, maxUses: kind === 'email' ? 1 : Number(v.maxUses), expiresInDays: Number(v.expiresInDays) }));
  const save = useWrite((v: object) => api<CreatedInvitation>(`/trips/${tripId}/invitations`, { method: 'POST', body: v }), setCreated, { quiet: true });
  if (created) return (
    <div className="space-y-4">
      <p>{created.emailSent ? `We sent the invitation to ${created.email}. You can also send this link yourself:` : created.email ? `Send this link to ${created.email}. It only works for that address.` : `Anyone with this link can join, up to ${created.maxUses} ${created.maxUses === 1 ? 'time' : 'times'}.`}</p>
      <Input label="Invitation link" readOnly value={created.url} onFocus={(e) => e.target.select()} hint="Shown only now. Create a new one if you lose it." />
      <div className="flex flex-wrap gap-2"><Button onClick={() => navigator.clipboard.writeText(created.url).then(() => toast.success('Link copied'), () => toast.error('Select the link and copy it'))}><Copy />Copy link</Button>{'share' in navigator && <Button variant="outline" onClick={() => void navigator.share({ title: 'Trip invitation', url: created.url }).catch(() => undefined)}><Share2 />Share</Button>}</div>
    </div>
  );
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit((v) => save.mutateAsync(v))}>
      <Segmented label="Invite" value={kind} onChange={(k) => { setKind(k); if (k === 'link' && f.values.role === 'ADMIN') f.set({ role: 'EDITOR' }); }} options={[{ value: 'email', label: 'One person by email' }, { value: 'link', label: 'With a link' }]} />
      {kind === 'email' && <Input label="Email" type="email" hint="They join after signing in with this address" {...f.field('email')} error={f.errors.email} />}
      <Select label="Role" {...f.field('role')}>{(kind === 'email' ? ['ADMIN', 'EDITOR', 'VIEWER'] : ['EDITOR', 'VIEWER']).map((r) => <option key={r} value={r}>{label(r)}</option>)}</Select>
      <div className="grid grid-cols-2 gap-3">{kind === 'link' && <Input label="How many people" inputMode="numeric" {...f.field('maxUses')} />}<Input label="Valid for days" inputMode="numeric" {...f.field('expiresInDays')} /></div>
      <FormError>{f.failure}</FormError><div className="flex justify-end"><Button type="submit" write busy={f.busy}>{kind === 'email' ? 'Invite' : 'Create link'}</Button></div>
    </form>
  );
}
