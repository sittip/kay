// File: frontend/src/pages/assets/asset-ui.test.ts
import { describe, expect, it } from 'vitest';
import { parseScan } from '@/lib/qr';
import { conditionsFor, isMoney, labelsHref, MAX_LABELS, parseLabelIds, statusAfterRepair } from './asset-ui';

const A = '0b6f1c1e-1111-4a4a-8b8b-000000000001';
const B = '0b6f1c1e-1111-4a4a-8b8b-000000000002';

describe('asset ui helpers', () => {
  it('offers only the conditions the API accepts for a manual status change', () => {
    expect(conditionsFor('DAMAGED')).toEqual(['DAMAGED', 'BROKEN']);
    expect(conditionsFor('IN_STOCK')).toEqual(['NEW', 'GOOD', 'FAIR']);
  });

  it('predicts the status after a repair', () => {
    expect(statusAfterRepair('GOOD')).toBe('IN_STOCK');
    expect(statusAfterRepair('FAIR')).toBe('IN_STOCK');
    expect(statusAfterRepair('BROKEN')).toBe('DAMAGED');
  });

  it('parses label ids: valid, unique, capped', () => {
    expect(parseLabelIds(`${A}, ${B.toUpperCase()},${A},nope,`)).toEqual([A, B]);
    expect(parseLabelIds(null)).toEqual([]);
    const many = Array.from({ length: 80 }, (_, i) => `0b6f1c1e-1111-4a4a-8b8b-${String(i).padStart(12, '0')}`);
    expect(parseLabelIds(many.join(','))).toHaveLength(MAX_LABELS);
    expect(labelsHref([A, B])).toBe(`/assets/labels?ids=${A},${B}`);
  });

  it('validates money inputs', () => {
    expect(isMoney('')).toBe(true);
    expect(isMoney('1500.50')).toBe(true);
    expect(isMoney('-1')).toBe(false);
    expect(isMoney('1.23456')).toBe(false);
  });

  it('recognises asset QR codes when scanning', () => {
    expect(parseScan(' ast:ast-000101 ')).toEqual({ kind: 'asset', code: 'AST:AST-000101' });
    expect(parseScan('LOC:WH-BKK-HQ:A-01')?.kind).toBe('location');
    expect(parseScan('5CD1234ABC')).toEqual({ kind: 'code', code: '5CD1234ABC' });
  });
});
