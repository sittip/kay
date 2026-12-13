// File: frontend/src/pages/repairs/repair-ui.test.ts
import { describe, expect, it } from 'vitest';
import { canReport, cleanParts, emptyPart, serviceStatus } from './repair-ui';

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

  it('cleans the part rows of a log: no price, positive quantities, blank rows ignored', () => {
    const { parts, errors } = cleanParts([
      { partName: ' Mainboard ', quantity: '1', unit: 'ชิ้น' },
      emptyPart(),
      { partName: 'Paste', quantity: '0.5', unit: '' },
      { partName: '', quantity: '2', unit: '' },
      { partName: 'Fan', quantity: '0', unit: '' },
      { partName: 'Screw', quantity: '1.23456', unit: '' },
    ]);
    expect(parts).toEqual([
      { partName: 'Mainboard', quantity: '1', unit: 'ชิ้น' },
      { partName: 'Paste', quantity: '0.5', unit: null },
    ]);
    expect(errors).toEqual({ 3: 'name', 4: 'quantity', 5: 'quantity' });
  });
});
