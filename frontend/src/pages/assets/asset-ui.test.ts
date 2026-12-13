// File: frontend/src/pages/assets/asset-ui.test.ts
import { describe, expect, it } from 'vitest';
import { parseScan } from '@/lib/qr';
import { isBadCondition, labelsHref, MAX_LABELS, parseLabelIds, STATUS_VARIANT } from './asset-ui';

const A = '0b6f1c1e-1111-4a4a-8b8b-000000000001';
const B = '0b6f1c1e-1111-4a4a-8b8b-000000000002';

describe('asset ui helpers', () => {
  it('flags bad conditions', () => {
    expect(isBadCondition('BROKEN')).toBe(true);
    expect(isBadCondition('DAMAGED')).toBe(true);
    expect(isBadCondition('FAIR')).toBe(false);
  });

  it('has a badge colour for every status', () => {
    expect(Object.keys(STATUS_VARIANT).sort()).toEqual(
      ['ASSIGNED', 'DAMAGED', 'DISPOSED', 'IN_STOCK', 'REPAIRED', 'REPAIR_REQUESTED', 'RETIRED', 'UNDER_REPAIR', 'WAITING_PARTS'],
    );
  });

  it('parses label ids: valid, unique, capped', () => {
    expect(parseLabelIds(`${A}, ${B.toUpperCase()},${A},nope,`)).toEqual([A, B]);
    expect(parseLabelIds(null)).toEqual([]);
    const many = Array.from({ length: 80 }, (_, i) => `0b6f1c1e-1111-4a4a-8b8b-${String(i).padStart(12, '0')}`);
    expect(parseLabelIds(many.join(','))).toHaveLength(MAX_LABELS);
    expect(labelsHref([A, B])).toBe(`/assets/labels?ids=${A},${B}`);
  });

  it('recognises asset QR codes when scanning', () => {
    expect(parseScan(' ast:ast-000101 ')).toEqual({ kind: 'asset', code: 'AST:AST-000101' });
    expect(parseScan('LOC:WH-BKK-HQ:A-01')?.kind).toBe('location');
    expect(parseScan('5CD1234ABC')).toEqual({ kind: 'code', code: '5CD1234ABC' });
  });
});
