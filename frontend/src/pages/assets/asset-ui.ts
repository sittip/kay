// File: frontend/src/pages/assets/asset-ui.ts
// Pure helpers of the asset pages: badge colours, condition rules (mirroring the API), label ids.
import type { AssetCondition, AssetStatus, WarrantyState } from '@/api/assets';
import { DECIMAL_PATTERN } from '@/lib/number';

type BadgeVariant = 'default' | 'outline' | 'success' | 'warning' | 'muted' | 'destructive';

export const STATUS_VARIANT: Record<AssetStatus, BadgeVariant> = {
  IN_STOCK: 'success',
  ASSIGNED: 'default',
  IN_REPAIR: 'warning',
  DAMAGED: 'destructive',
  LOST: 'muted',
  DISPOSED: 'muted',
};

export const WARRANTY_VARIANT: Record<WarrantyState, BadgeVariant> = {
  ACTIVE: 'success',
  EXPIRING: 'warning',
  EXPIRED: 'destructive',
  NONE: 'muted',
};

const BAD: readonly AssetCondition[] = ['DAMAGED', 'BROKEN'];

export const isBadCondition = (c: AssetCondition) => BAD.includes(c);

/** Conditions the API accepts with a manual status change (IN_STOCK needs a usable condition). */
export function conditionsFor(target: 'IN_STOCK' | 'DAMAGED'): AssetCondition[] {
  return target === 'DAMAGED' ? ['DAMAGED', 'BROKEN'] : ['NEW', 'GOOD', 'FAIR'];
}

/** Status an asset gets when a repair is completed with this condition. */
export function statusAfterRepair(condition: AssetCondition): 'IN_STOCK' | 'DAMAGED' {
  return isBadCondition(condition) ? 'DAMAGED' : 'IN_STOCK';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_LABELS = 60;

/** `?ids=a,b,c` of the label sheet: valid, unique uuids in order, at most MAX_LABELS. */
export function parseLabelIds(value: string | null): string[] {
  const ids = (value ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => UUID.test(s));
  return [...new Set(ids)].slice(0, MAX_LABELS);
}

export function labelsHref(ids: readonly string[]): string {
  return `/assets/labels?ids=${ids.slice(0, MAX_LABELS).join(',')}`;
}

/** Empty or a non-negative amount with at most 4 decimals (cost / sale value). */
export function isMoney(value: string): boolean {
  const v = value.trim();
  return v === '' || DECIMAL_PATTERN.test(v);
}
