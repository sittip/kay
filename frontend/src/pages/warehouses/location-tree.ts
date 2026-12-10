// File: frontend/src/pages/warehouses/location-tree.ts
// Pure helpers for the location tree page and the bulk grid dialog (unit-tested).
import type { LocationLevel, LocationNode } from '@/api/warehouses';

export const LOCATION_CODE_PATTERN = /^[A-Z0-9]{1,10}$/;
/** Same limit as the API (BULK_MAX_LOCATIONS). */
export const BULK_MAX = 2000;

/** Ids from the root down to `id` (inclusive); empty when not found. */
export function pathTo(nodes: readonly LocationNode[], id: string): string[] {
  for (const n of nodes) {
    if (n.id === id) return [n.id];
    const below = pathTo(n.children, id);
    if (below.length > 0) return [n.id, ...below];
  }
  return [];
}

export function findNode(nodes: readonly LocationNode[], id: string): LocationNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const found = findNode(n.children, id);
    if (found) return found;
  }
  return undefined;
}

/**
 * Keeps nodes whose full code or name contains `query` (case-insensitive), with their ancestors;
 * a matching node keeps its whole subtree. Returns the ids to expand so the matches are visible.
 */
export function filterTree(nodes: readonly LocationNode[], query: string): { nodes: LocationNode[]; expand: Set<string> } {
  const q = query.trim().toLowerCase();
  const expand = new Set<string>();
  if (!q) return { nodes: [...nodes], expand };
  const walk = (list: readonly LocationNode[]): LocationNode[] =>
    list.flatMap((n) => {
      if (n.fullCode.toLowerCase().includes(q) || (n.name ?? '').toLowerCase().includes(q)) return [n];
      const children = walk(n.children);
      if (children.length === 0) return [];
      expand.add(n.id);
      return [{ ...n, children }];
    });
  return { nodes: walk(nodes), expand };
}

/** Number of nodes per level, e.g. for the warehouse summary. */
export function countByLevel(nodes: readonly LocationNode[]): Record<LocationLevel, number> {
  const counts: Record<LocationLevel, number> = { ZONE: 0, RACK: 0, SHELF: 0, SLOT: 0 };
  const walk = (list: readonly LocationNode[]) =>
    list.forEach((n) => {
      counts[n.level]++;
      walk(n.children);
    });
  walk(nodes);
  return counts;
}

// --- bulk grid ---------------------------------------------------------------------------------

export interface BulkLevelForm {
  mode: 'range' | 'list';
  from: string;
  to: string;
  pad: string;
  prefix: string;
  /** Comma / space separated. */
  codes: string;
}

export const emptyBulkLevel = (): BulkLevelForm => ({ mode: 'range', from: '1', to: '5', pad: '2', prefix: '', codes: '' });

export type BulkLevelSpec = { codes: string[] } | { from: number; to: number; pad: number; prefix?: string };

export type BulkLevelError = 'range' | 'codes' | 'duplicate';

/** Converts one form row into the API's level spec, or the reason it is invalid. */
export function toLevelSpec(level: BulkLevelForm): { spec?: BulkLevelSpec; codes: string[]; error?: BulkLevelError } {
  if (level.mode === 'list') {
    const codes = level.codes
      .split(/[\s,]+/)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    if (codes.length === 0 || codes.some((c) => !LOCATION_CODE_PATTERN.test(c))) return { codes, error: 'codes' };
    if (new Set(codes).size !== codes.length) return { codes, error: 'duplicate' };
    return { spec: { codes }, codes };
  }
  const from = Number(level.from);
  const to = Number(level.to);
  const pad = Number(level.pad || '2');
  const prefix = level.prefix.trim().toUpperCase();
  if (![from, to, pad].every(Number.isInteger) || from < 0 || to < from || to > 9999 || pad < 1 || pad > 4 || !/^[A-Z0-9]{0,4}$/.test(prefix)) {
    return { codes: [], error: 'range' };
  }
  const codes: string[] = [];
  for (let n = from; n <= to && codes.length <= BULK_MAX; n++) codes.push(`${prefix}${String(n).padStart(pad, '0')}`);
  if (codes.some((c) => !LOCATION_CODE_PATTERN.test(c))) return { codes, error: 'range' };
  return { spec: prefix ? { from, to, pad, prefix } : { from, to, pad }, codes };
}

export interface BulkPreview {
  /** Locations per created level (1st level, 2nd …). */
  perLevel: number[];
  total: number;
  /** A few full codes of the deepest level, for the preview. */
  sample: string[];
  errors: (BulkLevelError | undefined)[];
}

/** What a grid below `parentFullCode` (null: at the warehouse root) would create. */
export function bulkPreview(parentFullCode: string | null, levels: readonly BulkLevelForm[]): BulkPreview {
  const parsed = levels.map(toLevelSpec);
  const perLevel: number[] = [];
  let product = 1;
  for (const p of parsed) {
    product *= p.codes.length;
    perLevel.push(product);
  }
  const total = perLevel.reduce((s, n) => s + n, 0);
  let sample: string[] = parentFullCode ? [parentFullCode] : [''];
  for (const p of parsed) {
    sample = sample.flatMap((s) => p.codes.slice(0, 3).map((c) => (s ? `${s}-${c}` : c))).slice(0, 6);
  }
  return { perLevel, total, sample: parsed.length ? sample : [], errors: parsed.map((p) => p.error) };
}
