// File: frontend/src/pages/assets/asset-ui.ts
// Pure helpers of the asset pages: badge colours, condition rules (mirroring the API), label ids.
import type { AssetCondition, AssetStatus, WarrantyState } from '@/api/assets';

type BadgeVariant = 'default' | 'outline' | 'success' | 'warning' | 'muted' | 'destructive';

export const STATUS_VARIANT: Record<AssetStatus, BadgeVariant> = {
  IN_STOCK: 'success',
  ASSIGNED: 'default',
  DAMAGED: 'destructive',
  REPAIR_REQUESTED: 'warning',
  UNDER_REPAIR: 'warning',
  WAITING_PARTS: 'warning',
  REPAIRED: 'success',
  RETIRED: 'muted',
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

