// File: backend/src/modules/assets/asset-rules.spec.ts
import {
  ASSET_STATUSES,
  ASSET_TRANSITIONS,
  availableActions,
  canTransition,
  conditionForStatus,
  daysBetween,
  parseWarrantyAlertDays,
  statusAfterRepair,
  warrantyState,
} from './asset-rules';

describe('asset state machine', () => {
  it('matches the documented transitions exactly (docs/05 §5.0 + manual IN_STOCK <-> DAMAGED)', () => {
    const allowed = ASSET_STATUSES.flatMap((from) => ASSET_STATUSES.filter((to) => canTransition(from, to)).map((to) => `${from}->${to}`));
    expect(allowed.sort()).toEqual(
      [
        'IN_STOCK->ASSIGNED',
        'IN_STOCK->IN_REPAIR',
        'IN_STOCK->DAMAGED',
        'IN_STOCK->LOST',
        'IN_STOCK->DISPOSED',
        'ASSIGNED->IN_STOCK',
        'ASSIGNED->DAMAGED',
        'ASSIGNED->LOST',
        'IN_REPAIR->IN_STOCK',
        'IN_REPAIR->DAMAGED',
        'DAMAGED->IN_STOCK',
        'DAMAGED->IN_REPAIR',
        'DAMAGED->DISPOSED',
        'DAMAGED->LOST',
        'LOST->IN_STOCK',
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
      expect(a.repair).toBe(canTransition(s, 'IN_REPAIR'));
      expect(a.dispose).toBe(canTransition(s, 'DISPOSED'));
      if (a.markDamaged) expect(canTransition(s, 'DAMAGED')).toBe(true);
      if (a.markInStock) expect(canTransition(s, 'IN_STOCK')).toBe(true);
    }
    expect(availableActions('ASSIGNED')).toEqual({ repair: false, markDamaged: false, markInStock: false, dispose: false });
  });
});

describe('conditions', () => {
  it('maps repair results to the next status', () => {
    expect(statusAfterRepair('GOOD')).toBe('IN_STOCK');
    expect(statusAfterRepair('FAIR')).toBe('IN_STOCK');
    expect(statusAfterRepair('DAMAGED')).toBe('DAMAGED');
    expect(statusAfterRepair('BROKEN')).toBe('DAMAGED');
  });

  it('defaults and validates the condition of a manual status change', () => {
    expect(conditionForStatus('DAMAGED', undefined)).toBe('DAMAGED');
    expect(conditionForStatus('DAMAGED', 'BROKEN')).toBe('BROKEN');
    expect(conditionForStatus('DAMAGED', 'GOOD')).toBeNull();
    expect(conditionForStatus('IN_STOCK', undefined)).toBe('GOOD');
    expect(conditionForStatus('IN_STOCK', 'FAIR')).toBe('FAIR');
    expect(conditionForStatus('IN_STOCK', 'BROKEN')).toBeNull();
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
