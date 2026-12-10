// File: backend/src/common/crud/changes.ts
// Helpers for PATCH endpoints: diff a DTO against the locked current row, write only what changed,
// and produce old/new values for the audit log.
import type { TxClient } from '../../database/database.service';

export interface FieldChange {
  field: string;
  column: string;
  before: unknown;
  after: unknown;
}

/** Compares a DTO value with the column value as node-postgres returns it (NUMERIC arrives as a string). */
export function sameValue(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (before === null || before === undefined || after === null || after === undefined) return false;
  if (typeof after === 'number' && typeof before === 'string') return Number(before) === after;
  if (typeof after === 'string' && typeof before === 'number') return Number(after) === before;
  if (typeof after === 'object' && typeof before === 'object') return stableJson(before) === stableJson(after);
  return false;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Fields present in the DTO (not undefined) whose value differs from the current row.
 * `fields` maps API field -> column; `current` is keyed by column.
 */
export function collectChanges<D extends object>(
  dto: D,
  current: Record<string, unknown>,
  fields: ReadonlyArray<readonly [keyof D & string, string]>,
): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const [field, column] of fields) {
    const after = (dto as Record<string, unknown>)[field];
    if (after === undefined) continue;
    const before = current[column];
    if (sameValue(before, after)) continue;
    changes.push({ field, column, before, after });
  }
  return changes;
}

/** Columns holding JSON documents: sent as JSON text so pg does not turn objects into arrays/records. */
const JSON_COLUMNS = new Set(['specifications']);

/**
 * UPDATE <table> SET <changed columns>[, updated_by] WHERE id = $1.
 * Table and column names come from code (whitelists), never from input.
 */
export async function applyChanges(
  client: TxClient,
  table: string,
  id: string,
  changes: readonly FieldChange[],
  actorId?: string,
): Promise<void> {
  if (changes.length === 0) return;
  const values: unknown[] = [id];
  const sets = changes.map((c) => {
    values.push(JSON_COLUMNS.has(c.column) ? JSON.stringify(c.after) : c.after);
    return `${c.column} = $${values.length}`;
  });
  if (actorId) {
    values.push(actorId);
    sets.push(`updated_by = $${values.length}`);
  }
  await client.query(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = $1`, values);
}

export function auditValues(changes: readonly FieldChange[]): { oldValues: Record<string, unknown>; newValues: Record<string, unknown> } {
  const oldValues: Record<string, unknown> = {};
  const newValues: Record<string, unknown> = {};
  for (const c of changes) {
    oldValues[c.field] = c.before;
    newValues[c.field] = c.after;
  }
  return { oldValues, newValues };
}

export function hasChange(changes: readonly FieldChange[], field: string): boolean {
  return changes.some((c) => c.field === field);
}

export function changeOf(changes: readonly FieldChange[], field: string): FieldChange | undefined {
  return changes.find((c) => c.field === field);
}
