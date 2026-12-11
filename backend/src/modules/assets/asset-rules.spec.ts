// File: backend/src/modules/assets/asset-rules.spec.ts
import {
  ASSET_STATUSES,
  ASSET_TRANSITIONS,
  availableActions,
  canTransition,
  daysBetween,
  isInRepair,
  parseWarrantyAlertDays,
  REPAIR_ASSET_STATUSES,
  serviceStatus,
  warrantyState,
} from './asset-rules';

describe('asset state machine', () => {
  it('matches the documented V3 transitions exactly (docs/05 §5.0)', () => {
    const allowed = ASSET_STATUSES.flatMap((from) => ASSET_STATUSES.filter((to) => canTransition(from, to)).map((to) => `${from}->${to}`));
    expect(allowed.sort()).toEqual(
      [
        'IN_STOCK->ASSIGNED',
        'IN_STOCK->REPAIR_REQUESTED',
        'IN_STOCK->RETIRED',
        'IN_STOCK->DISPOSED',
        'ASSIGNED->IN_STOCK',
        'ASSIGNED->REPAIR_REQUESTED',
        'REPAIR_REQUESTED->UNDER_REPAIR',
        'REPAIR_REQUESTED->WAITING_PARTS',
        'REPAIR_REQUESTED->REPAIRED',
        'REPAIR_REQUESTED->IN_STOCK',
        'REPAIR_REQUESTED->ASSIGNED',
        'UNDER_REPAIR->WAITING_PARTS',
        'UNDER_REPAIR->REPAIRED',
        'UNDER_REPAIR->IN_STOCK',
        'UNDER_REPAIR->ASSIGNED',
        'WAITING_PARTS->UNDER_REPAIR',
        'WAITING_PARTS->REPAIRED',
        'WAITING_PARTS->IN_STOCK',
        'WAITING_PARTS->ASSIGNED',
        'REPAIRED->IN_STOCK',
        'REPAIRED->ASSIGNED',
        'RETIRED->IN_STOCK',
        'RETIRED->DISPOSED',
      ].sort(),
    );
  });

  it('treats DISPOSED as terminal and never allows a self transition', () => {
    expect(ASSET_TRANSITIONS.DISPOSED).toEqual([]);
    for (const s of ASSET_STATUSES) expect(canTransition(s, s)).toBe(false);
  });

  it('offers actions only where the state machine allows them', () => {
    for (const s of ASSET_STATUSES) {
      const a = availableActions(s);
      expect(a.repair).toBe(canTransition(s, 'REPAIR_REQUESTED'));
      if (a.retire) expect(canTransition(s, 'RETIRED')).toBe(true);
      expect(a.dispose).toBe(canTransition(s, 'DISPOSED'));
    }
    expect(availableActions('ASSIGNED')).toEqual({ repair: true, retire: false, dispose: false });
    expect(availableActions('UNDER_REPAIR')).toEqual({ repair: false, retire: false, dispose: false });
  });

  it('knows the repair statuses and where a repaired asset goes back to', () => {
    expect(ASSET_STATUSES.filter(isInRepair)).toEqual(['REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED']);
    expect(serviceStatus(null)).toBe('IN_STOCK');
    expect(serviceStatus('u1')).toBe('ASSIGNED');
    for (const s of REPAIR_ASSET_STATUSES) expect(canTransition(s, 'IN_STOCK') && canTransition(s, 'ASSIGNED')).toBe(true);
  });
});

describe('warranty', () => {
  it('counts calendar days', () => {
    expect(daysBetween('2026-12-10', '2026-12-10')).toBe(0);
    expect(daysBetween('2026-12-10', '2027-01-09')).toBe(30);
    expect(daysBetween('2026-12-10', '2026-12-09')).toBe(-1);
  });

  it('classifies warranty end dates', () => {
    expect(warrantyState(null, '2026-12-10', 60)).toBe('NONE');
    expect(warrantyState('2026-12-09', '2026-12-10', 60)).toBe('EXPIRED');
    expect(warrantyState('2026-12-10', '2026-12-10', 60)).toBe('EXPIRING');
    expect(warrantyState('2027-02-08', '2026-12-10', 60)).toBe('EXPIRING');
    expect(warrantyState('2027-02-09', '2026-12-10', 60)).toBe('ACTIVE');
  });

  it('falls back to 60 alert days for invalid settings', () => {
    expect(parseWarrantyAlertDays(30)).toBe(30);
    expect(parseWarrantyAlertDays('30')).toBe(60);
    expect(parseWarrantyAlertDays(-1)).toBe(60);
    expect(parseWarrantyAlertDays(undefined)).toBe(60);
  });
});
