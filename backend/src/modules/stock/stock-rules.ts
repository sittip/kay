// File: backend/src/modules/stock/stock-rules.ts
// Pure helpers of the Stock Engine: settings parsing, request fingerprints and document-date rules.
import { createHash } from 'node:crypto';
import type { QueryResult, QueryResultRow } from 'pg';
import { AppException } from '../../common/errors/app-exception';

/** Anything that runs a parameterised query: the pool (DatabaseService) or a transaction client. */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

export interface StockSettings {
  allowBackdateDays: number;
  capacityMode: 'BLOCK' | 'WARN' | 'OFF';
  employeeSelfService: boolean;
  attachmentMaxBytes: number;
}

export const DEFAULT_STOCK_SETTINGS: StockSettings = {
  allowBackdateDays: 7,
  capacityMode: 'BLOCK',
  employeeSelfService: true,
  attachmentMaxBytes: 20 * 1024 * 1024,
};

const ATTACHMENT_HARD_LIMIT = 20 * 1024 * 1024; // chk_attachment_size

/** Parses system_settings rows (key -> jsonb value); invalid or missing values fall back to defaults. */
export function parseStockSettings(values: ReadonlyMap<string, unknown>): StockSettings {
  const days = values.get('stock.allow_backdate_days');
  const mode = values.get('stock.capacity_mode');
  const self = values.get('stock.employee_self_service');
  const maxBytes = values.get('attachment.max_size_bytes');
  return {
    allowBackdateDays: typeof days === 'number' && Number.isInteger(days) && days >= 0 && days <= 366 ? days : DEFAULT_STOCK_SETTINGS.allowBackdateDays,
    capacityMode: mode === 'BLOCK' || mode === 'WARN' || mode === 'OFF' ? mode : DEFAULT_STOCK_SETTINGS.capacityMode,
    employeeSelfService: typeof self === 'boolean' ? self : DEFAULT_STOCK_SETTINGS.employeeSelfService,
    attachmentMaxBytes:
      typeof maxBytes === 'number' && Number.isInteger(maxBytes) && maxBytes > 0 ? Math.min(maxBytes, ATTACHMENT_HARD_LIMIT) : DEFAULT_STOCK_SETTINGS.attachmentMaxBytes,
  };
}

export async function loadStockSettings(client: Queryable): Promise<StockSettings> {
  const { rows } = await client.query<{ key: string; value: unknown }>(
    `SELECT key::text AS key, value FROM system_settings
      WHERE key IN ('stock.allow_backdate_days', 'stock.capacity_mode', 'stock.employee_self_service', 'attachment.max_size_bytes')`,
  );
  return parseStockSettings(new Map(rows.map((r) => [r.key, r.value])));
}

/** JSON with object keys sorted at every depth; `undefined` members are dropped (same as JSON.stringify). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Fingerprint of a create request: replaying the same Idempotency-Key with a different body is refused. */
export function requestHash(kind: string, body: unknown): string {
  return createHash('sha256').update(`${kind}\n${canonicalJson(body)}`).digest('hex');
}

/** YYYY-MM-DD arithmetic on calendar dates (no time zone involved). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A document date must be today or at most `allowBackdateDays` in the past (dates in Asia/Bangkok). */
export function isDocumentDateAllowed(date: string, today: string, allowBackdateDays: number): boolean {
  return date <= today && date >= addDays(today, -allowBackdateDays);
}

/**
 * Asset Officers (asset.issue without the general stock permission) may move serialized assets only.
 * `lines[i]`: true = asset line, false = quantity line, undefined = unknown product (reported by validation).
 */
export function assertAssetLines(lines: readonly (boolean | undefined)[]): void {
  const offending = lines.flatMap((asset, i) => (asset === false ? [i] : []));
  if (offending.length > 0) throw new AppException('FORBIDDEN', { details: { reason: 'ASSET_ONLY', lines: offending } });
}

export function isSerialized(product: { tracking_type: string } | undefined): boolean | undefined {
  return product ? product.tracking_type === 'SERIALIZED' : undefined;
}
