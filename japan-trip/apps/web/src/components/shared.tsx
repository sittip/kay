import type { Currency, ExpenseType } from '@jtrip/shared-types';
import { CURRENCIES, CURRENCY_CODES } from '@jtrip/shared-types';
import { useQuery } from '@tanstack/react-query';
import { Bed, Car, Fuel, Luggage, Plane, Shield, ShoppingBag, Siren, SlidersHorizontal, Tag, Ticket, TrainFront, Utensils, Wifi, X, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { request } from '@/lib/api';
import { useCategories, useMembers } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Input, Select } from './ui/field';

const icons: Record<string, LucideIcon> = { plane: Plane, bed: Bed, train: TrainFront, utensils: Utensils, 'shopping-bag': ShoppingBag, ticket: Ticket, shield: Shield, wifi: Wifi, luggage: Luggage, car: Car, fuel: Fuel, siren: Siren };
export function CategoryIcon({ name, className }: { name: string; className?: string }) {
  const Icon = icons[name] ?? Tag;
  return <span aria-hidden className={cn('grid size-9 shrink-0 place-items-center rounded-full bg-navy-100 text-navy-700', className)}><Icon className="size-[1.1rem]" /></span>;
}
export const CurrencyOptions = ({ first = [], short }: { first?: Currency[]; short?: boolean }) => [...new Set([...first, ...CURRENCY_CODES])].map((c) => <option key={c} value={c}>{short ? c : `${c}, ${CURRENCIES[c].name}`}</option>);

/** Images need the access token, so they are fetched here instead of by an img tag. */
export function useImage(path: string | null, version?: string) {
  const { data } = useQuery({ queryKey: ['image', path, version], queryFn: async () => (await request(path!)).blob(), enabled: !!path, staleTime: Infinity });
  const url = useMemo(() => (data ? URL.createObjectURL(data) : null), [data]);
  useEffect(() => () => void (url && setTimeout(() => URL.revokeObjectURL(url), 1000)), [url]);
  return url;
}

export type Filters = { from?: string; to?: string; memberId?: string; categoryId?: string; type?: ExpenseType };
const KEYS = ['from', 'to', 'memberId', 'categoryId', 'type'] as const;
/** Filters live in the address, so a filtered view can be reloaded, shared and left with Back. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const values = Object.fromEntries(KEYS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : []))) as Filters;
  const set = (patch: Record<string, string>) => setParams((p) => {
    for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
    if (!('page' in patch)) p.delete('page');
    return p;
  }, { replace: true });
  return { params, values, set, clear: () => set(Object.fromEntries(KEYS.map((k) => [k, '']))) };
}
export function FilterBar({ hideType }: { hideType?: boolean }) {
  const { values, set, clear } = useFilters();
  const { data: members } = useMembers();
  const { data: categories } = useCategories();
  const [open, setOpen] = useState(false);
  const count = Object.keys(values).length;
  return (
    <div className="mb-5">
      <Button variant="outline" className="w-full justify-between md:hidden" aria-expanded={open} onClick={() => setOpen(!open)}><span className="flex items-center gap-2"><SlidersHorizontal />Filters</span>{count > 0 && <span className="text-sm text-muted">{count} on</span>}</Button>
      <div role="group" aria-label="Filters" className={cn('mt-3 grid grid-cols-2 items-end gap-3 md:mt-0 md:flex md:flex-wrap', !open && 'max-md:hidden')}>
        <Input label="From" type="date" value={values.from ?? ''} max={values.to} onChange={(e) => set({ from: e.target.value })} />
        <Input label="To" type="date" value={values.to ?? ''} min={values.from} onChange={(e) => set({ to: e.target.value })} />
        <Select label="Paid by" value={values.memberId ?? ''} onChange={(e) => set({ memberId: e.target.value })} wrap="md:w-40"><option value="">Everyone</option>{members?.map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>)}</Select>
        <Select label="Category" value={values.categoryId ?? ''} onChange={(e) => set({ categoryId: e.target.value })} wrap="md:w-44"><option value="">All</option>{categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        {!hideType && <Select label="Type" value={values.type ?? ''} onChange={(e) => set({ type: e.target.value })} wrap="md:w-40"><option value="">All</option><option value="PERSONAL">Personal</option><option value="SHARED">Shared</option></Select>}
        {count > 0 && <Button variant="ghost" onClick={clear}><X />Clear</Button>}
      </div>
    </div>
  );
}
