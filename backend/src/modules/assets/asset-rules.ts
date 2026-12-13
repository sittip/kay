// File: backend/src/modules/assets/asset-rules.ts
// Pure rules of the asset lifecycle. ASSET_TRANSITIONS mirrors fn_asset_transition_allowed()
// (migration 0026: V3 statuses + DAMAGED): the service checks first to answer with a precise error, the database
// trigger guarantees the rule for every writer.
import type { Queryable } from '../stock/stock-rules';

export const ASSET_STATUSES = [
  'IN_STOCK',
  'ASSIGNED',
  'DAMAGED',
  'REPAIR_REQUESTED',
  'UNDER_REPAIR',
  'WAITING_PARTS',
  'REPAIRED',
  'RETIRED',
  'DISPOSED',
] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** Statuses of an asset with a repair request in progress (it cannot be issued, returned or counted out). */
export const REPAIR_ASSET_STATUSES: readonly AssetStatus[] = ['REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED'];
/** Off the books: no slot, no holder, no stock. */
export const INACTIVE_ASSET_STATUSES: readonly AssetStatus[] = ['RETIRED', 'DISPOSED'];

export function isInRepair(status: AssetStatus): boolean {
  return REPAIR_ASSET_STATUSES.includes(status);
}

/** Reasons a user may retire an asset with. */
export const RETIREMENT_CODES = ['LOST', 'UNREPAIRABLE', 'OBSOLETE', 'OTHER'] as const;
export type RetirementCode = (typeof RETIREMENT_CODES)[number];
/** Set only by the repair parts flow: a serialized spare part issued for a repair (migration 0031). */
export const USED_IN_REPAIR = 'USED_IN_REPAIR';
/** Every retirement code an asset can carry. */
export const ASSET_RETIREMENT_CODES = [...RETIREMENT_CODES, USED_IN_REPAIR] as const;
export type AssetRetirementCode = (typeof ASSET_RETIREMENT_CODES)[number];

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
  'REPAIR_REQUESTED',
  'REPAIR_UPDATED',
  'REPAIR_CLOSED',
  'RETIRED',
] as const;
export type AssetEventType = (typeof ASSET_EVENT_TYPES)[number];

export const DISPOSAL_METHODS = ['SOLD', 'SCRAPPED', 'DONATED', 'WRITTEN_OFF'] as const;
export type DisposalMethod = (typeof DISPOSAL_METHODS)[number];

export const WARRANTY_STATES = ['NONE', 'ACTIVE', 'EXPIRING', 'EXPIRED'] as const;
export type WarrantyState = (typeof WARRANTY_STATES)[number];

export const ASSET_TRANSITIONS: Readonly<Record<AssetStatus, readonly AssetStatus[]>> = {
  IN_STOCK: ['ASSIGNED', 'DAMAGED', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED'],
  ASSIGNED: ['IN_STOCK', 'DAMAGED', 'REPAIR_REQUESTED'],
  DAMAGED: ['IN_STOCK', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED'],
  REPAIR_REQUESTED: ['UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED'],
  UNDER_REPAIR: ['WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED'],
  WAITING_PARTS: ['UNDER_REPAIR', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED'],
  REPAIRED: ['IN_STOCK', 'ASSIGNED', 'DAMAGED'],
  RETIRED: ['IN_STOCK', 'DAMAGED', 'DISPOSED'],
  DISPOSED: [],
};

export function canTransition(from: AssetStatus, to: AssetStatus): boolean {
  return ASSET_TRANSITIONS[from].includes(to);
}

/** Statuses of an asset sitting on a store slot (counted as stock): usable (IN_STOCK) or damaged (DAMAGED). */
export const SHELF_ASSET_STATUSES: readonly AssetStatus[] = ['IN_STOCK', 'DAMAGED'];
/** A repair can be requested for an asset in the store (usable or damaged) or with its holder. */
export const REPAIRABLE_FROM: readonly AssetStatus[] = ['IN_STOCK', 'ASSIGNED', 'DAMAGED'];
/** Retire (ADJUSTMENT OUT) from the store; dispose from the store (ADJUSTMENT OUT) or after retirement (no stock). */
export const RETIRABLE_FROM: readonly AssetStatus[] = ['IN_STOCK', 'DAMAGED'];
export const DISPOSABLE_FROM: readonly AssetStatus[] = ['IN_STOCK', 'DAMAGED', 'RETIRED'];
/** Transfers move assets between slots: usable, damaged or repaired ones; repair statuses only with asset.override. */
export const TRANSFERABLE_FROM: readonly AssetStatus[] = ['IN_STOCK', 'DAMAGED', 'REPAIRED'];

const BAD_CONDITIONS: readonly AssetCondition[] = ['DAMAGED', 'BROKEN'];

export function isBadCondition(condition: AssetCondition): boolean {
  return BAD_CONDITIONS.includes(condition);
}

/** Status of an asset on a store slot: DAMAGED when its condition is DAMAGED / BROKEN (it cannot be issued). */
export function shelfStatus(condition: AssetCondition): 'IN_STOCK' | 'DAMAGED' {
  return isBadCondition(condition) ? 'DAMAGED' : 'IN_STOCK';
}

/** SQL twin of shelfStatus() for a condition expression. */
export function shelfStatusSql(conditionExpr: string): string {
  return `(CASE WHEN ${conditionExpr} IN ('DAMAGED','BROKEN') THEN 'DAMAGED' ELSE 'IN_STOCK' END)::asset_status`;
}

/** Status of a repaired / cancelled asset going back to service: its holder keeps it, else it goes to its slot. */
export function serviceStatus(holderId: string | null, condition: AssetCondition): 'IN_STOCK' | 'ASSIGNED' | 'DAMAGED' {
  return holderId ? 'ASSIGNED' : shelfStatus(condition);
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
export function availableActions(status: AssetStatus): { repair: boolean; retire: boolean; dispose: boolean } {
  return {
    repair: REPAIRABLE_FROM.includes(status),
    retire: RETIRABLE_FROM.includes(status),
    dispose: DISPOSABLE_FROM.includes(status),
  };
}
