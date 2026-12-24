import type { Budget, BudgetOverview } from '@jtrip/shared-types';
import { moneyOrZero } from '@jtrip/validation';
import { compare, subtract } from '@jtrip/financial-engine';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { z } from 'zod';
import { CategoryIcon } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton, Dialog } from '@/components/ui/dialog';
import { Badge, Card, Loaded, Meter, PageHeader } from '@/components/ui/display';
import { FormError, MoneyInput, Textarea } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/form';
import { useCan, useTrip, useTripId, useTripQuery, useWrite } from '@/lib/queries';
import { money, plainAmount } from '@/lib/utils';

type Target = { title: string; scope: 'TOTAL' | Budget['scope']; categoryId?: string | null; id?: string | null; amount?: string; notes?: string | null };
interface Line { planned: string; actual: string; remaining: string; utilization: string | null }

export function BudgetPage() {
  const q = useTripQuery<BudgetOverview>('/budgets');
  const { data: trip } = useTrip();
  const admin = useCan('ADMIN');
  const editor = useCan('EDITOR');
  const [target, setTarget] = useState<Target | null>(null);
  const cur = trip?.baseCurrency ?? 'THB';
  const line = (l: Line) => (
    <>
      <p className="mb-1.5 flex flex-wrap justify-between gap-x-4 text-sm">
        <span><strong className="font-medium text-navy-900">{money(l.actual, cur)}</strong> <span className="text-muted">of {money(l.planned, cur)}</span></span>
        <span className={l.remaining.startsWith('-') ? 'font-medium text-bad' : 'text-muted'}>{l.remaining.startsWith('-') ? `${money(l.remaining.slice(1), cur)} over` : `${money(l.remaining, cur)} left`}{l.utilization && `, ${l.utilization}%`}</span>
      </p>
      <Meter value={l.utilization} />
    </>
  );
  return (
    <>
      <PageHeader title="Budget Planner">Actual amounts come from the recorded expenses. Everyone is told when a budget reaches 80% and 100%.</PageHeader>
      <Loaded query={q}>{(b) => {
        const other = (scope: 'SHARED' | 'INDIVIDUAL') => b.budgets.find((x) => x.scope === scope);
        const shared = other('SHARED');
        const mine = other('INDIVIDUAL');
        const rest = subtract(b.overall.planned, b.allocated);
        const special = (title: string, note: string, scope: 'SHARED' | 'INDIVIDUAL', x: Budget | undefined, can: boolean) => (
          <Card>
            <div className="mb-3 flex items-start justify-between gap-3"><div><h2 className="text-lg">{title}</h2><p className="text-sm text-muted">{note}</p></div>
              {can && <Button write variant="outline" size="sm" onClick={() => setTarget({ title, scope, id: x?.id, amount: x?.amount, notes: x?.notes })}>{x ? <Pencil /> : <Plus />}{x ? 'Edit' : 'Set'}</Button>}</div>
            {x ? <>{line({ planned: x.amount, actual: x.actual, remaining: x.remaining, utilization: x.utilization })}{x.notes && <p className="mt-2 text-sm text-muted">{x.notes}</p>}</> : <p className="text-muted">Not set</p>}
          </Card>
        );
        return (
          <div className="space-y-4">
            <Card>
              <div className="mb-3 flex items-start justify-between gap-3"><h2 className="text-lg">Whole trip</h2>{admin && <Button write variant="outline" size="sm" onClick={() => setTarget({ title: 'Whole trip', scope: 'TOTAL', amount: b.overall.planned })}><Pencil />Edit</Button>}</div>
              {line(b.overall)}
              {Number(b.overall.planned) > 0 && Number(b.allocated) > 0 && <p className="mt-3 text-sm">{compare(rest, 0) < 0 ? <span className="text-bad">The categories add up to {money(subtract(b.allocated, b.overall.planned), cur)} more than the whole trip.</span> : <span className="text-muted">{money(rest, cur)} is not assigned to a category yet.</span>}</p>}
            </Card>
            <div className="grid gap-4 md:grid-cols-2">
              {special('Shared expenses', 'For everything the group splits', 'SHARED', shared, admin)}
              {special('My own budget', 'Counts your share of everything. Only you see it', 'INDIVIDUAL', mine, editor)}
            </div>
            <Card className="p-0 md:p-0">
              <h2 className="px-4 pt-4 text-lg md:px-5">Categories</h2>
              <ul className="divide-y">{b.categories.map((c) => (
                <li key={c.categoryId} className="flex items-center gap-3 px-4 py-3 md:px-5">
                  <CategoryIcon name={c.icon} />
                  <div className="min-w-0 flex-1 md:grid md:grid-cols-[14rem_1fr] md:items-center md:gap-4">
                    <span className="flex items-center gap-2 font-medium text-navy-900">{c.name}{c.utilization && Number(c.utilization) >= 100 ? <Badge tone="bad">Used up</Badge> : c.utilization && Number(c.utilization) >= 80 ? <Badge tone="warn">Almost used</Badge> : null}</span>
                    <div>{c.budgetId ? line(c) : <span className="text-sm text-muted">{Number(c.actual) ? `${money(c.actual, cur)} spent, no budget` : 'No budget'}</span>}</div>
                  </div>
                  {admin && <Button write variant="ghost" size="icon" aria-label={`${c.budgetId ? 'Edit' : 'Set'} budget for ${c.name}`} onClick={() => setTarget({ title: c.name, scope: 'CATEGORY', categoryId: c.categoryId, id: c.budgetId, amount: c.planned, notes: b.budgets.find((x) => x.id === c.budgetId)?.notes })}>{c.budgetId ? <Pencil /> : <Plus />}</Button>}
                </li>
              ))}</ul>
            </Card>
          </div>
        );
      }}</Loaded>
      <Dialog open={!!target} onClose={() => setTarget(null)} title={target ? `Budget: ${target.title}` : ''}>{target && <BudgetForm target={target} currency={cur} onDone={() => setTarget(null)} />}</Dialog>
    </>
  );
}

const form = z.object({ amount: moneyOrZero, notes: z.string().max(500).optional() });
function BudgetForm({ target: t, currency, onDone }: { target: Target; currency: string; onDone: () => void }) {
  const tripId = useTripId();
  const total = t.scope === 'TOTAL';
  const f = useForm(form, { amount: t.id || total ? plainAmount(t.amount) : '', notes: t.notes ?? '' });
  const save = useWrite((v: z.output<typeof form>) => {
    if (total) return api(`/trips/${tripId}`, { method: 'PATCH', body: { totalBudget: v.amount } });
    const body = { amount: v.amount, notes: v.notes ?? null };
    return t.id ? api(`/budgets/${t.id}`, { method: 'PATCH', body }) : api(`/trips/${tripId}/budgets`, { method: 'POST', body: { ...body, scope: t.scope, categoryId: t.categoryId } });
  }, 'Budget saved', { quiet: true });
  const remove = useWrite(() => api(`/budgets/${t.id}`, { method: 'DELETE' }), 'Budget removed', { quiet: true });
  return (
    <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await save.mutateAsync(v); onDone(); })}>
      <MoneyInput label={`Amount, ${currency}`} {...f.field('amount')} />
      {!total && <Textarea label="Notes" {...f.field('notes')} />}
      <FormError>{f.failure}</FormError>
      <div className="flex justify-end gap-2">
        {t.id && <ConfirmButton title={`Remove the budget for ${t.title}?`} description="The expenses stay as they are." action="Remove budget" confirm={async () => { await remove.mutateAsync(); onDone(); }}>Remove</ConfirmButton>}
        <Button type="submit" write busy={f.busy}>Save budget</Button>
      </div>
    </form>
  );
}
