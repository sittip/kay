// File: backend/src/database/seeds/locations.ts
// Pure generator for the Warehouse > Zone > Rack > Shelf > Slot tree (unit-tested).

export type LocationLevel = 'ZONE' | 'RACK' | 'SHELF' | 'SLOT';

export interface ZoneLayout {
  code: string; // e.g. "A"
  name: string;
  racks: number;
  shelvesPerRack: number;
  slotsPerShelf: number;
  slotCapacity?: string; // NUMERIC as string
  slotCapacityUnitCode?: string;
}

export interface LocationNode {
  level: LocationLevel;
  code: string;
  fullCode: string;
  parentFullCode: string | null;
  name: string;
  qrCode: string;
  capacity: string | null;
  capacityUnitCode: string | null;
  sortOrder: number;
}

export const pad2 = (n: number): string => String(n).padStart(2, '0');

export function locationQr(warehouseCode: string, fullCode: string): string {
  return `LOC:${warehouseCode}:${fullCode}`;
}

/** Returns nodes ordered parent-before-child, so they can be inserted sequentially. */
export function buildLocationTree(warehouseCode: string, zones: readonly ZoneLayout[]): LocationNode[] {
  const nodes: LocationNode[] = [];
  const seen = new Set<string>();
  const push = (n: Omit<LocationNode, 'qrCode'>): void => {
    if (seen.has(n.fullCode)) {
      throw new Error(`Duplicate location code ${n.fullCode} in ${warehouseCode}`);
    }
    seen.add(n.fullCode);
    nodes.push({ ...n, qrCode: locationQr(warehouseCode, n.fullCode) });
  };

  zones.forEach((zone, zi) => {
    if (!/^[A-Z0-9]{1,10}$/.test(zone.code)) throw new Error(`Invalid zone code: ${zone.code}`);
    if (zone.racks < 1 || zone.shelvesPerRack < 1 || zone.slotsPerShelf < 1) {
      throw new Error(`Zone ${zone.code}: racks/shelves/slots must be >= 1`);
    }
    push({ level: 'ZONE', code: zone.code, fullCode: zone.code, parentFullCode: null, name: zone.name, capacity: null, capacityUnitCode: null, sortOrder: zi });
    for (let r = 1; r <= zone.racks; r++) {
      const rackFull = `${zone.code}-${pad2(r)}`;
      push({ level: 'RACK', code: pad2(r), fullCode: rackFull, parentFullCode: zone.code, name: `Rack ${rackFull}`, capacity: null, capacityUnitCode: null, sortOrder: r });
      for (let s = 1; s <= zone.shelvesPerRack; s++) {
        const shelfFull = `${rackFull}-${pad2(s)}`;
        push({ level: 'SHELF', code: pad2(s), fullCode: shelfFull, parentFullCode: rackFull, name: `Shelf ${shelfFull}`, capacity: null, capacityUnitCode: null, sortOrder: s });
        for (let t = 1; t <= zone.slotsPerShelf; t++) {
          const slotFull = `${shelfFull}-${pad2(t)}`;
          push({
            level: 'SLOT',
            code: pad2(t),
            fullCode: slotFull,
            parentFullCode: shelfFull,
            name: `Slot ${slotFull}`,
            capacity: zone.slotCapacity ?? null,
            capacityUnitCode: zone.slotCapacity ? (zone.slotCapacityUnitCode ?? null) : null,
            sortOrder: t,
          });
        }
      }
    }
  });
  return nodes;
}
