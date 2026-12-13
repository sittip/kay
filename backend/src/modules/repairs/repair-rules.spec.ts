// File: backend/src/modules/repairs/repair-rules.spec.ts
import { ASSET_TRANSITIONS } from '../assets/asset-rules';
import {
  assetStatusFor,
  canApply,
  DEFAULT_SLA_HOURS,
  isOverdue,
  parseSlaHours,
  REPAIR_ACTIONS,
  REPAIR_STATUSES,
  targetStatus,
  type RepairAction,
  type RepairStatus,
} from './repair-rules';

describe('repair workflow', () => {
  it('follows the documented path', () => {
    const allowed = (Object.keys(REPAIR_ACTIONS) as RepairAction[]).flatMap((a) =>
      REPAIR_STATUSES.filter((s) => canApply(a, s)).map((s) => `${s}-${a}->${REPAIR_ACTIONS[a].to}`),
    );
    expect(allowed.sort()).toEqual(
      [
        'REPAIR_REQUESTED-receive->RECEIVED',
        'RECEIVED-diagnose->DIAGNOSING',
        'RECEIVED-start->UNDER_REPAIR',
        'DIAGNOSING-start->UNDER_REPAIR',
        'WAITING_PARTS-start->UNDER_REPAIR',
        'DIAGNOSING-waitParts->WAITING_PARTS',
        'UNDER_REPAIR-waitParts->WAITING_PARTS',
        'DIAGNOSING-complete->COMPLETED',
        'UNDER_REPAIR-complete->COMPLETED',
        'WAITING_PARTS-complete->COMPLETED',
        'COMPLETED-close->CLOSED',
        'UNREPAIRABLE-close->CLOSED',
        'REPAIR_REQUESTED-cancel->CANCELLED',
        'RECEIVED-cancel->CANCELLED',
        'DIAGNOSING-cancel->CANCELLED',
        'UNDER_REPAIR-cancel->CANCELLED',
        'WAITING_PARTS-cancel->CANCELLED',
      ].sort(),
    );
  });

  it('completes as COMPLETED when repaired and UNREPAIRABLE when not', () => {
    expect(targetStatus('complete', 'REPAIRED')).toBe('COMPLETED');
    expect(targetStatus('complete', 'NOT_REPAIRED')).toBe('UNREPAIRABLE');
    expect(targetStatus('diagnose')).toBe('DIAGNOSING');
  });

  it('treats CLOSED and CANCELLED as terminal', () => {
    for (const a of Object.keys(REPAIR_ACTIONS) as RepairAction[]) {
      expect(canApply(a, 'CLOSED')).toBe(false);
      expect(canApply(a, 'CANCELLED')).toBe(false);
    }
  });

  it('maps every request step to an asset status the asset state machine accepts', () => {
    for (const service of ['IN_STOCK', 'ASSIGNED', 'DAMAGED'] as const) {
      for (const a of Object.keys(REPAIR_ACTIONS) as RepairAction[]) {
        for (const from of REPAIR_STATUSES.filter((s) => canApply(a, s))) {
          for (const outcome of ['REPAIRED', 'NOT_REPAIRED'] as const) {
            const before = assetStatusFor(from, service, outcome);
            const after = assetStatusFor(targetStatus(a, outcome), service, outcome);
            if (before !== after) expect(ASSET_TRANSITIONS[before]).toContain(after);
          }
        }
      }
      // A new request: from service to REPAIR_REQUESTED.
      expect(ASSET_TRANSITIONS[service]).toContain(assetStatusFor('REPAIR_REQUESTED', service));
    }
  });

  it('sends a repaired asset to REPAIRED and a not repairable one straight back', () => {
    const cases: [RepairStatus, string | null, string][] = [
      ['COMPLETED', 'REPAIRED', 'REPAIRED'],
      ['COMPLETED', 'REPAIRED', 'REPAIRED'],
      ['UNREPAIRABLE', 'NOT_REPAIRED', 'ASSIGNED'],
      ['DIAGNOSING', null, 'UNDER_REPAIR'],
      ['CLOSED', 'REPAIRED', 'ASSIGNED'],
      ['CANCELLED', null, 'ASSIGNED'],
    ];
    for (const [s, outcome, expected] of cases) expect(assetStatusFor(s, 'ASSIGNED', outcome as never)).toBe(expected);
  });
});

describe('SLA', () => {
  it('reads the setting with fallbacks', () => {
    expect(parseSlaHours(undefined)).toEqual(DEFAULT_SLA_HOURS);
    expect(parseSlaHours({ URGENT: 8, HIGH: -1, LOW: 'x' })).toEqual({ ...DEFAULT_SLA_HOURS, URGENT: 8 });
  });

  it('is overdue only while active', () => {
    const now = new Date('2026-12-10T10:00:00Z');
    const past = new Date('2026-12-10T09:00:00Z');
    expect(isOverdue('UNDER_REPAIR', past, now)).toBe(true);
    expect(isOverdue('COMPLETED', past, now)).toBe(false);
    expect(isOverdue('RECEIVED', new Date('2026-12-11T00:00:00Z'), now)).toBe(false);
  });
});
