// File: frontend/src/pages/repairs/repair-ui.test.ts
import { describe, expect, it } from 'vitest';
import type { IssuedPart } from '@/api/repairs';
import { canReport, isPositiveQty, returnableParts, returnQtyError, serviceStatus } from './repair-ui';

describe('repair ui helpers', () => {
  it('reports only assets in service', () => {
    expect(canReport('IN_STOCK')).toBe(true);
    expect(canReport('ASSIGNED')).toBe(true);
    expect(canReport('DAMAGED')).toBe(true);
    for (const s of ['REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'RETIRED', 'DISPOSED'] as const) expect(canReport(s)).toBe(false);
  });

  it('returns the asset to its holder or the shelf (DAMAGED when broken)', () => {
    expect(serviceStatus('u1', 'BROKEN')).toBe('ASSIGNED');
    expect(serviceStatus(null, 'GOOD')).toBe('IN_STOCK');
    expect(serviceStatus(null, 'BROKEN')).toBe('DAMAGED');
  });

  it('lists the issued parts still out and checks a return quantity against them', () => {
    const part = (documentStatus: 'POSTED' | 'REVERSED', usedQuantity: string) =>
      ({ itemId: `${documentStatus}-${usedQuantity}`, documentStatus, usedQuantity }) as unknown as IssuedPart;
    const parts = [part('POSTED', '2'), part('POSTED', '0'), part('REVERSED', '0'), part('POSTED', '0.5')];
    expect(returnableParts(parts).map((p) => p.itemId)).toEqual(['POSTED-2', 'POSTED-0.5']);
    expect(returnQtyError('1', '2')).toBeNull();
    expect(returnQtyError('2', '2')).toBeNull();
    expect(returnQtyError('2.0001', '2')).toBe('tooMany');
    expect(returnQtyError('0.25', '0.5')).toBeNull();
    expect(returnQtyError('0', '2')).toBe('quantity');
    expect(returnQtyError('abc', '2')).toBe('quantity');
    expect(returnQtyError('1.23456', '2')).toBe('quantity');
    expect(isPositiveQty('3')).toBe(true);
    expect(isPositiveQty('-1')).toBe(false);
  });
});
