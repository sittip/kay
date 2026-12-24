import type { TransportOverview } from '@jtrip/shared-types';
import { Plus } from 'lucide-react';
import { Link } from 'react-router';
import { BarPanel } from '@/components/charts';
import { Button } from '@/components/ui/button';
import { Badge, Card, Empty, Loaded, PageHeader } from '@/components/ui/display';
import { useCan, useTrip, useTripQuery } from '@/lib/queries';
import { money, shortDate } from '@/lib/utils';
import { modeLabel } from './transport-labels';

export function Transport() {
  const q = useTripQuery<TransportOverview>('/transport');
  const { data: trip } = useTrip();
  const editor = useCan('EDITOR');
  const base = trip?.baseCurrency ?? 'THB';
  const add = <Button asChild variant="accent"><Link to="new"><Plus />Add transport</Link></Button>;
  return (
    <>
      <PageHeader title="Transportation" actions={editor && add}>Trains, buses, taxis and driving. Everything here also counts as an expense.</PageHeader>
      <Loaded query={q}>{(o) => o.items.length === 0 ? <Card><Empty title="No journeys yet" action={editor && add}>Add your airport train or a Shinkansen ticket with its route and price.</Empty></Card> : (
        <div className="grid items-start gap-4 lg:grid-cols-[1fr_24rem]">
          <Card className="p-0 md:p-0"><ul className="divide-y">{o.items.map((e) => (
            <li key={e.id}><Link to={`../expenses/${e.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-navy-50 md:px-5">
              <span className="w-14 shrink-0 text-sm text-muted">{shortDate(e.expenseDate)}</span>
              <span className="min-w-0 flex-1"><span className="block font-medium text-navy-900">{e.transport.origin && e.transport.destination ? <>{e.transport.origin} <span className="font-normal text-muted">to</span> {e.transport.destination}</> : e.name}</span><span className="flex flex-wrap items-center gap-1.5 text-sm text-muted">{modeLabel[e.transport.mode]}{e.transport.provider && `, ${e.transport.provider}`}, {e.paidByName}{e.kind === 'REFUND' && <Badge tone="good">Refund</Badge>}{e.type === 'PERSONAL' && <Badge>Personal</Badge>}</span></span>
              <span className="text-right"><span className="block font-medium text-navy-900">{money(e.baseAmount, base)}</span>{e.currency !== base && <span className="block text-sm text-muted">{money(e.amount, e.currency)}</span>}</span>
            </Link></li>
          ))}</ul></Card>
          <div className="space-y-4">
            <Card><p className="text-sm text-muted">Total transport</p><p className="font-display text-2xl font-black text-navy-900">{money(o.totalBase, base)}</p>{trip && trip.localCurrency !== base && <p className="text-muted">{money(o.totalLocal, trip.localCurrency)}</p>}</Card>
            <BarPanel title="By transport" currency={base} rows={o.byMode.map((m) => ({ name: modeLabel[m.mode], amount: m.baseAmount }))} series={[{ key: 'amount', name: 'Spent', color: '#257de0' }]} empty="Nothing to compare" />
          </div>
        </div>
      )}</Loaded>
    </>
  );
}
