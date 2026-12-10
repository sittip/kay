// File: backend/src/modules/assets/asset-rules.ts
// Pure rules of the asset lifecycle. ASSET_TRANSITIONS mirrors fn_asset_transition_allowed()
// (migration 0016): the service checks first to answer with a precise error, the database
// trigger guarantees the rule for every writer.
import type { Queryable } from '../stock/stock-rules';

export const ASSET_STATUSES = ['IN_STOCK', 'ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'DAMAGED', 'BROKEN'] as const;
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];

export const ASSET_EVENT_TYPES = [
  'CREATED',
  'RECEIVED',
  'ASSIGNED',
  'RETURNED',
  'TRANSFERRED',
  'REPAIR_SENT',
  'REPAIR_COMPLETED',
  'STATUS_CHANGED',
  'ADJUSTED',
  'DISPOSED',
  'UPDATED',
] as const;
export type AssetEventType = (typeof ASSET_EVENT_TYPES)[number];

export const REPAIR_STATUSES = ['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export type RepairStatus = (typeof REPAIR_STATUSES)[number];

export const DISPOSAL_METHODS = ['SOLD', 'SCRAPPED', 'DONATED', 'WRITTEN_OFF'] as const;
export type DisposalMethod = (typeof DISPOSAL_METHODS)[number];

export const WARRANTY_STATES = ['NONE', 'ACTIVE', 'EXPIRING', 'EXPIRED'] as const;
export type WarrantyState = (typeof WARRANTY_STATES)[number];

export const ASSET_TRANSITIONS: Readonly<Record<AssetStatus, readonly AssetStatus[]>> = {
  IN_STOCK: ['ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED'],
  ASSIGNED: ['IN_STOCK', 'DAMAGED', 'LOST'],
  IN_REPAIR: ['IN_STOCK', 'DAMAGED'],
  DAMAGED: ['IN_STOCK', 'IN_REPAIR', 'DISPOSED', 'LOST'],
  LOST: ['IN_STOCK'],
  DISPOSED: [],
};

export function canTransition(from: AssetStatus, to: AssetStatus): boolean {
  return ASSET_TRANSITIONS[from].includes(to);
}

/** Statuses an asset may be sent to repair / disposed from: it must be in custody at a slot. */
export const REPAIRABLE_FROM: readonly AssetStatus[] = ['IN_STOCK', 'DAMAGED'];
export const DISPOSABLE_FROM: readonly AssetStatus[] = ['IN_STOCK', 'DAMAGED'];

/** Manual status changes (no stock movement): between usable and damaged only. */
export const MANUAL_STATUS_TARGETS = ['IN_STOCK', 'DAMAGED'] as const;
export type ManualStatusTarget = (typeof MANUAL_STATUS_TARGETS)[number];

const BAD_CONDITIONS: readonly AssetCondition[] = ['DAMAGED', 'BROKEN'];

export function isBadCondition(condition: AssetCondition): boolean {
  return BAD_CONDITIONS.includes(condition);
}

/** Status after a finished repair: usable again unless it came back damaged / broken. */
export function statusAfterRepair(conditionAfter: AssetCondition): 'IN_STOCK' | 'DAMAGED' {
  return isBadCondition(conditionAfter) ? 'DAMAGED' : 'IN_STOCK';
}

/** Default and allowed conditions for a manual status change. */
export function conditionForStatus(target: ManualStatusTarget, requested: AssetCondition | undefined): AssetCondition | null {
  const condition = requested ?? (target === 'DAMAGED' ? 'DAMAGED' : 'GOOD');
  return isBadCondition(condition) === (target === 'DAMAGED') ? condition : null;
}

/** Days from `today` to `end` (both YYYY-MM-DD); negative when already past. */
export function daysBetween(today: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** Warranty state on `today`: EXPIRING within `alertDays` days (inclusive), EXPIRED after the end date. */
export function warrantyState(warrantyEnd: string | null, today: string, alertDays: number): WarrantyState {
  if (!warrantyEnd) return 'NONE';
  const left = daysBetween(today, warrantyEnd);
  if (left < 0) return 'EXPIRED';
  return left <= alertDays ? 'EXPIRING' : 'ACTIVE';
}

export const DEFAULT_WARRANTY_ALERT_DAYS = 60;

export function parseWarrantyAlertDays(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3650 ? value : DEFAULT_WARRANTY_ALERT_DAYS;
}

export async function loadWarrantyAlertDays(client: Queryable): Promise<number> {
  const { rows } = await client.query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'asset.warranty_alert_days'`);
  return parseWarrantyAlertDays(rows[0]?.value);
}

/** Actions the UI may offer for an asset in a given status (permissions are checked separately). */
export function availableActions(status: AssetStatus): { repair: boolean; markDamaged: boolean; markInStock: boolean; dispose: boolean } {
  return {
    repair: REPAIRABLE_FROM.includes(status),
    markDamaged: status === 'IN_STOCK',
    markInStock: status === 'DAMAGED',
    dispose: DISPOSABLE_FROM.includes(status),
  };
}
