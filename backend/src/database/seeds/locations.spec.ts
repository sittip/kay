// File: backend/src/database/seeds/locations.spec.ts
import { buildLocationTree, locationQr } from './locations';

describe('buildLocationTree', () => {
  const tree = buildLocationTree('WH-T', [
    { code: 'A', name: 'Zone A', racks: 2, shelvesPerRack: 2, slotsPerShelf: 3, slotCapacity: '10', slotCapacityUnitCode: 'UNIT' },
  ]);

  it('creates zone, racks, shelves and slots with the expected counts', () => {
    const count = (level: string) => tree.filter((n) => n.level === level).length;
    expect(count('ZONE')).toBe(1);
    expect(count('RACK')).toBe(2);
    expect(count('SHELF')).toBe(4);
    expect(count('SLOT')).toBe(12);
  });

  it('builds hierarchical full codes and QR payloads', () => {
    const slot = tree.find((n) => n.fullCode === 'A-02-01-03');
    expect(slot).toMatchObject({
      level: 'SLOT',
      code: '03',
      parentFullCode: 'A-02-01',
      qrCode: 'LOC:WH-T:A-02-01-03',
      capacity: '10',
      capacityUnitCode: 'UNIT',
    });
    expect(locationQr('WH-T', 'A')).toBe('LOC:WH-T:A');
  });

  it('orders every parent before its children', () => {
    const seen = new Set<string>();
    for (const node of tree) {
      if (node.parentFullCode) expect(seen.has(node.parentFullCode)).toBe(true);
      seen.add(node.fullCode);
    }
  });

  it('gives capacity only to slots', () => {
    expect(tree.filter((n) => n.level !== 'SLOT').every((n) => n.capacity === null)).toBe(true);
  });

  it('rejects duplicate zones and invalid layouts', () => {
    const zone = { code: 'A', name: 'A', racks: 1, shelvesPerRack: 1, slotsPerShelf: 1 };
    expect(() => buildLocationTree('W', [zone, zone])).toThrow('Duplicate location code A');
    expect(() => buildLocationTree('W', [{ ...zone, code: 'a-1' }])).toThrow('Invalid zone code');
    expect(() => buildLocationTree('W', [{ ...zone, racks: 0 }])).toThrow('must be >= 1');
  });
});
