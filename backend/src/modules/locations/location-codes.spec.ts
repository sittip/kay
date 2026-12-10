import {
  BulkPlanError,
  bulkSize,
  childLevel,
  fullCodeOf,
  levelCodes,
  locationQr,
  parseLocationQr,
  planBulk,
  renamedFullCode,
} from './location-codes';

describe('location codes', () => {
  it('derives the child level', () => {
    expect(childLevel(null)).toBe('ZONE');
    expect(childLevel('ZONE')).toBe('RACK');
    expect(childLevel('SHELF')).toBe('SLOT');
    expect(childLevel('SLOT')).toBeNull();
  });

  it('builds and parses QR payloads', () => {
    expect(fullCodeOf(null, 'A')).toBe('A');
    expect(fullCodeOf('A-01', '02')).toBe('A-01-02');
    expect(locationQr('WH-BKK-HQ', 'A-01-02')).toBe('LOC:WH-BKK-HQ:A-01-02');
    expect(parseLocationQr(' loc:wh-bkk-hq:a-01-02 ')).toEqual({ warehouseCode: 'WH-BKK-HQ', fullCode: 'A-01-02' }); // scanners may lower-case
    expect(parseLocationQr('LOC:wh-bkk-hq:a-01-02')).toEqual({ warehouseCode: 'WH-BKK-HQ', fullCode: 'A-01-02' });
    expect(parseLocationQr('AST:AST-000001')).toBeNull();
    expect(parseLocationQr('LOC:WH:A 01')).toBeNull();
  });

  it('rewrites full codes under a renamed node', () => {
    expect(renamedFullCode('A', 'A', 'Z')).toBe('Z');
    expect(renamedFullCode('A-01-02', 'A-01', 'A-09')).toBe('A-09-02');
    expect(() => renamedFullCode('A-011', 'A-01', 'A-09')).toThrow();
  });

  it('expands ranges and explicit codes', () => {
    expect(levelCodes({ from: 1, to: 3 })).toEqual(['01', '02', '03']);
    expect(levelCodes({ from: 9, to: 10, pad: 3, prefix: 'r' })).toEqual(['R009', 'R010']);
    expect(levelCodes({ codes: [' a', 'b'] })).toEqual(['A', 'B']);
    expect(() => levelCodes({ from: 5, to: 1 })).toThrow(BulkPlanError);
  });
});

describe('planBulk', () => {
  it('plans racks x shelves x slots under a zone, parents first', () => {
    const plan = planBulk({ level: 'ZONE', fullCode: 'A' }, [{ from: 1, to: 2 }, { from: 1, to: 3 }, { from: 1, to: 4 }]);
    expect(plan).toHaveLength(2 + 6 + 24);
    expect(bulkSize([{ from: 1, to: 2 }, { from: 1, to: 3 }, { from: 1, to: 4 }])).toBe(32);
    expect(plan[0]).toEqual({ level: 'RACK', code: '01', fullCode: 'A-01', parentFullCode: 'A', sortOrder: 1 });
    expect(plan.filter((p) => p.level === 'SLOT').map((p) => p.fullCode).slice(0, 2)).toEqual(['A-01-01-01', 'A-01-01-02']);
    const index = new Map(plan.map((p, i) => [p.fullCode, i]));
    for (const p of plan) if (p.parentFullCode && index.has(p.parentFullCode)) expect(index.get(p.parentFullCode)!).toBeLessThan(index.get(p.fullCode)!);
  });

  it('plans zones at the warehouse root', () => {
    const plan = planBulk(null, [{ codes: ['A', 'B'] }, { from: 1, to: 1 }]);
    expect(plan.map((p) => `${p.level}:${p.fullCode}`)).toEqual(['ZONE:A', 'ZONE:B', 'RACK:A-01', 'RACK:B-01']);
    expect(plan[0].parentFullCode).toBeNull();
  });

  it('rejects grids that are too deep, too large or have bad codes', () => {
    const reason = (fn: () => unknown) => {
      try {
        fn();
        return null;
      } catch (e) {
        return (e as BulkPlanError).reason;
      }
    };
    expect(reason(() => planBulk({ level: 'SHELF', fullCode: 'A-01-01' }, [{ from: 1, to: 2 }, { from: 1, to: 2 }]))).toBe('TOO_DEEP');
    expect(reason(() => planBulk(null, [{ from: 1, to: 50 }, { from: 1, to: 50 }]))).toBe('TOO_LARGE');
    expect(reason(() => planBulk(null, [{ codes: ['A-1'] }]))).toBe('INVALID_CODE');
    expect(reason(() => planBulk(null, [{ codes: ['A', 'a'] }]))).toBe('DUPLICATE_CODE');
    expect(reason(() => planBulk(null, []))).toBe('EMPTY_LEVEL');
  });
});
