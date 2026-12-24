import type { InvitationPreview } from '@jtrip/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, Loaded } from '@/components/ui/display';
import { api } from '@/lib/api';
import { useWrite } from '@/lib/queries';
import { dateRange, label } from '@/lib/utils';

export function Invite() {
  const { token } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['invitations', token], queryFn: () => api<InvitationPreview>(`/invitations/${token}`), retry: false, refetchOnWindowFocus: false });
  const accept = useWrite(() => api<{ tripId: string }>(`/invitations/${token}/accept`, { method: 'POST' }), (r) => void navigate(`/trips/${r.tripId}/dashboard`, { replace: true }));
  const reject = useWrite(() => api(`/invitations/${token}/reject`, { method: 'POST' }), () => void navigate('/trips', { replace: true }));
  return (
    <div className="mx-auto max-w-lg">
      <Loaded query={q}>{(i) => (
        <Card>
          <p className="text-muted">{i.invitedBy} invited you to</p>
          <h1 className="mt-1 text-3xl font-black">{i.tripName}</h1>
          <p className="mt-2">{i.destination}, {dateRange(i.startDate, i.endDate)}</p>
          <p className="mt-4">You will join as <strong>{label(i.role).toLowerCase()}</strong>. {i.role === 'VIEWER' ? 'You can see the shared plans and expenses.' : i.role === 'EDITOR' ? 'You can add expenses and see the shared ones.' : 'You can add expenses, manage budgets and invite others.'}</p>
          <div className="mt-6 flex gap-2"><Button write variant="accent" busy={accept.isPending} onClick={() => accept.mutate()}>Join trip</Button><Button write variant="outline" busy={reject.isPending} onClick={() => reject.mutate()}>Decline</Button></div>
        </Card>
      )}</Loaded>
    </div>
  );
}
