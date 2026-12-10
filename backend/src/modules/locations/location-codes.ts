// Pure rules for location codes, QR payloads and bulk ("grid") creation. Unit-tested.
//
// Tree: Warehouse > ZONE > RACK > SHELF > SLOT. A location's full code is its ancestors' codes
// joined with "-" (e.g. "A-01-03-05"). Codes therefore must not contain "-": that keeps full codes
// unambiguous, so renaming a node can rewrite its subtree's full codes by prefix.
// QR payload: "LOC:<warehouse code>:<full code>" (warehouse codes never change; see migration 0014).

export type LocationLevel = 'ZONE' | 'RACK' | 'SHELF' | 'SLOT';
export const LOCATION_LEVELS: readonly LocationLevel[] = ['ZONE', 'RACK', 'SHELF', 'SLOT'];

export const LOCATION_CODE_PATTERN = /^[A-Z0-9]{1,10}$/;
export const BULK_MAX_LOCATIONS = 2000;

/** Level of a child of `parentLevel` (null = warehouse root -> ZONE); null when nothing can go below. */
export function childLevel(parentLevel: LocationLevel | null): LocationLevel | null {
  if (parentLevel === null) return 'ZONE';
  const i = LOCATION_LEVELS.indexOf(parentLevel);
  return LOCATION_LEVELS[i + 1] ?? null;
}

export function fullCodeOf(parentFullCode: string | null, code: string): string {
  return parentFullCode ? `${parentFullCode}-${code}` : code;
}

export function locationQr(warehouseCode: string, fullCode: string): string {
  return `LOC:${warehouseCode}:${fullCode}`;
}

/** "LOC:WH-BKK-HQ:A-01-02-03" -> { warehouseCode, fullCode }; anything else -> null. */
export function parseLocationQr(payload: string): { warehouseCode: string; fullCode: string } | null {
  const match = /^LOC:([^:\s]+):([A-Za-z0-9-]+)$/i.exec(payload.trim());
  return match ? { warehouseCode: match[1].toUpperCase(), fullCode: match[2].toUpperCase() } : null;
}

/** Full code of a node after an ancestor (or itself) is renamed: replaces the leading `oldPrefix`. */
export function renamedFullCode(fullCode: string, oldPrefix: string, newPrefix: string): string {
  if (fullCode === oldPrefix) return newPrefix;
  if (!fullCode.startsWith(`${oldPrefix}-`)) throw new Error(`${fullCode} is not under ${oldPrefix}`);
  return newPrefix + fullCode.slice(oldPrefix.length);
}

/** One level of a grid: explicit codes, or a numeric range with zero padding and an optional prefix. */
export interface BulkLevelSpec {
  codes?: string[];
  from?: number;
  to?: number;
  pad?: number;
  prefix?: string;
}

export interface PlannedLocation {
  level: LocationLevel;
  code: string;
  fullCode: string;
  /** null = at the warehouse root (a zone). */
  parentFullCode: string | null;
  sortOrder: number;
}

export class BulkPlanError extends Error {
  constructor(
    readonly reason: 'TOO_DEEP' | 'EMPTY_LEVEL' | 'INVALID_CODE' | 'DUPLICATE_CODE' | 'TOO_LARGE' | 'INVALID_RANGE',
    readonly detail: Record<string, unknown> = {},
  ) {
    super(reason);
  }
}

export function levelCodes(spec: BulkLevelSpec): string[] {
  if (spec.codes && spec.codes.length > 0) return spec.codes.map((c) => c.trim().toUpperCase());
  const from = spec.from ?? 1;
  const to = spec.to ?? from;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) throw new BulkPlanError('INVALID_RANGE', { from, to });
  const pad = spec.pad ?? 2;
  const prefix = (spec.prefix ?? '').trim().toUpperCase();
  const out: string[] = [];
  for (let n = from; n <= to; n++) out.push(`${prefix}${String(n).padStart(pad, '0')}`);
  return out;
}

/** Number of locations a grid creates (before skipping existing ones), without building it. */
export function bulkSize(levels: readonly BulkLevelSpec[]): number {
  let product = 1;
  let total = 0;
  for (const spec of levels) {
    const count = spec.codes && spec.codes.length > 0 ? spec.codes.length : Math.max(0, (spec.to ?? spec.from ?? 1) - (spec.from ?? 1) + 1);
    product *= count;
    total += product;
  }
  return total;
}

/**
 * Every location of a grid under `parent` (null = warehouse root), parents before children.
 * E.g. parent Zone "A", levels [01..10] x [01..05] x [01..04] -> 10 racks + 50 shelves + 200 slots.
 */
export function planBulk(
  parent: { level: LocationLevel; fullCode: string } | null,
  levels: readonly BulkLevelSpec[],
  max = BULK_MAX_LOCATIONS,
): PlannedLocation[] {
  if (levels.length === 0) throw new BulkPlanError('EMPTY_LEVEL', { index: 0 });
  const size = bulkSize(levels);
  if (size > max) throw new BulkPlanError('TOO_LARGE', { count: size, max });

  const levelList: LocationLevel[] = [];
  let current: LocationLevel | null = parent?.level ?? null;
  for (let i = 0; i < levels.length; i++) {
    const next = childLevel(current);
    if (!next) throw new BulkPlanError('TOO_DEEP', { levels: levels.length, parentLevel: parent?.level ?? null });
    levelList.push(next);
    current = next;
  }

  const codesPerLevel = levels.map((spec, index) => {
    const codes = levelCodes(spec);
    if (codes.length === 0) throw new BulkPlanError('EMPTY_LEVEL', { index });
    const seen = new Set<string>();
    for (const code of codes) {
      if (!LOCATION_CODE_PATTERN.test(code)) throw new BulkPlanError('INVALID_CODE', { index, code });
      if (seen.has(code)) throw new BulkPlanError('DUPLICATE_CODE', { index, code });
      seen.add(code);
    }
    return codes;
  });

  const out: PlannedLocation[] = [];
  let parents: (string | null)[] = [parent?.fullCode ?? null];
  codesPerLevel.forEach((codes, depth) => {
    const next: string[] = [];
    for (const parentFullCode of parents) {
      codes.forEach((code, i) => {
        const fullCode = fullCodeOf(parentFullCode, code);
        out.push({ level: levelList[depth], code, fullCode, parentFullCode, sortOrder: i + 1 });
        next.push(fullCode);
      });
    }
    parents = next;
  });
  return out;
}
