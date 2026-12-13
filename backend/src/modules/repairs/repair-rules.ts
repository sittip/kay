// File: backend/src/modules/repairs/repair-rules.ts
// Pure rules of the repair workflow (V3-C, docs/05 §5.6). The service checks them first to answer with a
// precise error; the asset trigger of migration 0021 guards the asset side for every writer.
//
// Spec names (ASSET HUB Phase 5, migration 0027): New = REPAIR_REQUESTED, Received, Diagnosing, In Progress =
// UNDER_REPAIR, Waiting Parts, Completed / Unrepairable, Closed (+ CANCELLED).
//
//   REPAIR_REQUESTED --receive--> RECEIVED --diagnose--> DIAGNOSING --start--> UNDER_REPAIR <--> WAITING_PARTS
//   (diagnosis is optional: RECEIVED --start--> UNDER_REPAIR; DIAGNOSING --waitParts--> WAITING_PARTS)
//   DIAGNOSING / UNDER_REPAIR / WAITING_PARTS --complete--> COMPLETED (REPAIRED) or UNREPAIRABLE (NOT_REPAIRED)
//   COMPLETED / UNREPAIRABLE --close--> CLOSED;  any active status --cancel--> CANCELLED
// Asset status follows the request: REPAIR_REQUESTED (requested / received), UNDER_REPAIR, WAITING_PARTS,
// REPAIRED (completed, repaired) and back to IN_STOCK / DAMAGED (by condition) / ASSIGNED when closed, cancelled or not repairable.
import type { AssetStatus } from '../assets/asset-rules';

export const REPAIR_STATUSES = [
  'REPAIR_REQUESTED',
  'RECEIVED',
  'DIAGNOSING',
  'UNDER_REPAIR',
  'WAITING_PARTS',
  'COMPLETED',
  'UNREPAIRABLE',
  'CLOSED',
  'CANCELLED',
] as const;
export type RepairStatus = (typeof REPAIR_STATUSES)[number];

export const ACTIVE_REPAIR_STATUSES: readonly RepairStatus[] = ['REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS'];
/** Statuses in which spare parts may be issued (also enforced by trg_tx_repair_parts_guard). */
export const PARTS_ISSUE_STATUSES: readonly RepairStatus[] = ['RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS'];

export const REPAIR_PROBLEM_TYPES = [
  'POWER_FAILURE',
  'HARDWARE_FAILURE',
  'NETWORK_PROBLEM',
  'DISPLAY_PROBLEM',
  'SOFTWARE_PROBLEM',
  'PHYSICAL_DAMAGE',
  'OTHER',
] as const;
export type RepairProblemType = (typeof REPAIR_PROBLEM_TYPES)[number];

export const REPAIR_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type RepairPriority = (typeof REPAIR_PRIORITIES)[number];

export const REPAIR_OUTCOMES = ['REPAIRED', 'NOT_REPAIRED'] as const;
export type RepairOutcome = (typeof REPAIR_OUTCOMES)[number];

export const ATTACHMENT_TAGS = ['BEFORE', 'AFTER'] as const;
export type AttachmentTag = (typeof ATTACHMENT_TAGS)[number];

export type RepairAction = 'receive' | 'diagnose' | 'start' | 'waitParts' | 'complete' | 'close' | 'cancel';

/** Request statuses each action may start from, and the status it leads to. */
export const REPAIR_ACTIONS: Readonly<Record<RepairAction, { from: readonly RepairStatus[]; to: RepairStatus }>> = {
  receive: { from: ['REPAIR_REQUESTED'], to: 'RECEIVED' },
  diagnose: { from: ['RECEIVED'], to: 'DIAGNOSING' },
  start: { from: ['RECEIVED', 'DIAGNOSING', 'WAITING_PARTS'], to: 'UNDER_REPAIR' },
  waitParts: { from: ['DIAGNOSING', 'UNDER_REPAIR'], to: 'WAITING_PARTS' },
  complete: { from: ['DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS'], to: 'COMPLETED' },
  close: { from: ['COMPLETED', 'UNREPAIRABLE'], to: 'CLOSED' },
  cancel: { from: ACTIVE_REPAIR_STATUSES, to: 'CANCELLED' },
};

/** Status an action leads to: complete is COMPLETED when repaired, UNREPAIRABLE when not. */
export function targetStatus(action: RepairAction, outcome?: RepairOutcome | null): RepairStatus {
  return action === 'complete' && outcome === 'NOT_REPAIRED' ? 'UNREPAIRABLE' : REPAIR_ACTIONS[action].to;
}

export function canApply(action: RepairAction, status: RepairStatus): boolean {
  return REPAIR_ACTIONS[action].from.includes(status);
}

export function isActiveRepair(status: RepairStatus): boolean {
  return ACTIVE_REPAIR_STATUSES.includes(status);
}

/**
 * Asset status while the request is in `status`. `service` is where the asset goes back to (IN_STOCK or
 * DAMAGED on its slot by condition, ASSIGNED with its holder); `outcome` decides it for COMPLETED.
 */
export function assetStatusFor(status: RepairStatus, service: 'IN_STOCK' | 'ASSIGNED' | 'DAMAGED', outcome?: RepairOutcome | null): AssetStatus {
  switch (status) {
    case 'REPAIR_REQUESTED':
    case 'RECEIVED':
      return 'REPAIR_REQUESTED';
    case 'DIAGNOSING':
    case 'UNDER_REPAIR':
      return 'UNDER_REPAIR';
    case 'WAITING_PARTS':
      return 'WAITING_PARTS';
    case 'COMPLETED':
      return outcome === 'NOT_REPAIRED' ? service : 'REPAIRED';
    case 'UNREPAIRABLE':
      return service;
    case 'CLOSED':
    case 'CANCELLED':
      return service;
  }
}

export const DEFAULT_SLA_HOURS: Readonly<Record<RepairPriority, number>> = { URGENT: 24, HIGH: 72, NORMAL: 168, LOW: 336 };

/** Setting repair.sla_hours: hours per priority; invalid entries fall back to the defaults. */
export function parseSlaHours(value: unknown): Record<RepairPriority, number> {
  const out = { ...DEFAULT_SLA_HOURS };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const p of REPAIR_PRIORITIES) {
      const v = (value as Record<string, unknown>)[p];
      if (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 24 * 365) out[p] = v;
    }
  }
  return out;
}

/** Active and past its due time. */
export function isOverdue(status: RepairStatus, dueAt: Date, now: Date): boolean {
  return isActiveRepair(status) && dueAt.getTime() < now.getTime();
}
