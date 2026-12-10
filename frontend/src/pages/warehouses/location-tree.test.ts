// File: frontend/src/pages/warehouses/location-tree.test.ts
import { describe, expect, it } from 'vitest';
import type { LocationNode } from '@/api/warehouses';
import { parseScan, qrMatrix } from '@/lib/qr';
import { bulkPreview, countByLevel, emptyBulkLevel, filterTree, findNode, pathTo, toLevelSpec } from './location-tree';

function node(fullCode: string, level: LocationNode['level'], children: LocationNode[] = [], name: string | null = null): LocationNode {
  return {
    id: fullCode,
    warehouseId: 'w',
    warehouseCode: 'WH',
    parentId: null,
    level,
    code: fullCode.split('-').pop()!,
    fullCode,
    name,
    qrCode: `LOC:WH:${fullCode}`,
    capacity: null,
    capacityUnit: null,
    maxWeightKg: null,
    sortOrder: 0,
    isActive: true,
    childCount: children.length,
    quantity: '0',
    productCount: 0,
    assetCount: 0,
    createdAt: '',
    updatedAt: '',
    version: '1',
    children,
  };
}

const TREE = [
  node('A', 'ZONE', [node('A-01', 'RACK', [node('A-01-01', 'SHELF', [node('A-01-01-01', 'SLOT'), node('A-01-01-02', 'SLOT')])])], 'Zone A'),
  node('B', 'ZONE', [node('B-01', 'RACK', [], 'Cold rack')]),
];

describe('location tree helpers', () => {
  it('finds nodes and the path to them', () => {
    expect(pathTo(TREE, 'A-01-01-02')).toEqual(['A', 'A-01', 'A-01-01', 'A-01-01-02']);
    expect(pathTo(TREE, 'nope')).toEqual([]);
    expect(findNode(TREE, 'B-01')?.name).toBe('Cold rack');
    expect(countByLevel(TREE)).toEqual({ ZONE: 2, RACK: 2, SHELF: 1, SLOT: 2 });
  });

  it('filters by code or name, keeping ancestors expanded', () => {
    const byCode = filterTree(TREE, 'a-01-01-02');
    expect(byCode.nodes.map((n) => n.fullCode)).toEqual(['A']);
    expect(byCode.nodes[0].children[0].children[0].children.map((n) => n.fullCode)).toEqual(['A-01-01-02']);
    expect([...byCode.expand].sort()).toEqual(['A', 'A-01', 'A-01-01']);

    const byName = filterTree(TREE, 'cold');
    expect(byName.nodes.map((n) => n.fullCode)).toEqual(['B']);
    // A matching node keeps its whole subtree.
    expect(filterTree(TREE, 'zone a').nodes[0].children).toHaveLength(1);
    expect(filterTree(TREE, '  ').nodes).toHaveLength(2);
  });
});

describe('bulk grid preview', () => {
  it('converts ranges and lists into API level specs', () => {
    expect(toLevelSpec({ ...emptyBulkLevel(), from: '1', to: '3', pad: '2' })).toMatchObject({ spec: { from: 1, to: 3, pad: 2 }, codes: ['01', '02', '03'] });
    expect(toLevelSpec({ ...emptyBulkLevel(), from: '1', to: '2', pad: '1', prefix: 'r' }).codes).toEqual(['R1', 'R2']);
    expect(toLevelSpec({ ...emptyBulkLevel(), mode: 'list', codes: 'a, b c' })).toMatchObject({ spec: { codes: ['A', 'B', 'C'] } });
    expect(toLevelSpec({ ...emptyBulkLevel(), mode: 'list', codes: 'A-1' }).error).toBe('codes');
    expect(toLevelSpec({ ...emptyBulkLevel(), mode: 'list', codes: 'A a' }).error).toBe('duplicate');
    expect(toLevelSpec({ ...emptyBulkLevel(), from: '5', to: '1' }).error).toBe('range');
  });

  it('counts what a grid creates and shows sample codes', () => {
    const preview = bulkPreview('A', [
      { ...emptyBulkLevel(), mode: 'list', codes: 'R1 R2' },
      { ...emptyBulkLevel(), from: '1', to: '5' },
      { ...emptyBulkLevel(), from: '1', to: '10' },
    ]);
    expect(preview.perLevel).toEqual([2, 10, 100]);
    expect(preview.total).toBe(112);
    expect(preview.sample[0]).toBe('A-R1-01-01');
    expect(bulkPreview(null, [{ ...emptyBulkLevel(), mode: 'list', codes: 'X' }]).sample).toEqual(['X']);
  });
});

describe('QR helpers', () => {
  it('builds a square module matrix', () => {
    const m = qrMatrix('LOC:WH-BKK-HQ:A-01-02-03');
    expect(m.size).toBeGreaterThanOrEqual(21);
    expect(m.path).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);
  });

  it('recognises location labels and falls back to product codes', () => {
    expect(parseScan(' loc:wh-bkk-hq:a-01 ')).toEqual({ kind: 'location', payload: 'LOC:WH-BKK-HQ:A-01', warehouseCode: 'WH-BKK-HQ', fullCode: 'A-01' });
    expect(parseScan('8850123456789')).toEqual({ kind: 'code', code: '8850123456789' });
    expect(parseScan('   ')).toBeNull();
  });
});
