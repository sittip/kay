// File: backend/src/common/audit/audit.service.ts
// Writes audit_logs (append-only). Pass the transaction client to make the audit row part of the
// same commit as the change it describes; without a client it is written on its own.
import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService, TxClient } from '../../database/database.service';
import { RequestContext } from '../context/request-context';

export interface AuditEntry {
  action: string; // e.g. USER.UPDATE, AUTH.LINK, ROLE.UPDATE
  entityType: string; // table / aggregate name
  entityId?: string | null;
  warehouseId?: string | null;
  oldValues?: unknown;
  newValues?: unknown;
  /** Defaults to the authenticated user of the current request. */
  actorId?: string | null;
  actorEmail?: string | null;
}

const SENSITIVE_KEY = /pass(word)?|secret|token|api[_-]?key|authorization|service[_-]?role/i;
const REDACTED = '[REDACTED]';
const MAX_DEPTH = 8;

/** Deep-copies a value and redacts sensitive keys so secrets never reach the audit trail. */
export function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (depth > MAX_DEPTH) return '[TRUNCATED]';
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Set) return [...value].map((v) => sanitizeForAudit(v, depth + 1));
  if (value instanceof Map) return sanitizeForAudit(Object.fromEntries(value), depth + 1);
  if (Array.isArray(value)) return value.map((v) => sanitizeForAudit(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? REDACTED : sanitizeForAudit(v, depth + 1);
    }
    return out;
  }
  return value;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly db: DatabaseService) {}

  async record(entry: AuditEntry, client?: TxClient): Promise<void> {
    const ctx = RequestContext.get();
    const actorId = entry.actorId !== undefined ? entry.actorId : (ctx?.user?.id ?? null);
    const actorEmail = entry.actorEmail !== undefined ? entry.actorEmail : (ctx?.user?.email ?? null);
    const params = [
      actorId,
      actorEmail,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.warehouseId ?? null,
      entry.oldValues === undefined ? null : JSON.stringify(sanitizeForAudit(entry.oldValues)),
      entry.newValues === undefined ? null : JSON.stringify(sanitizeForAudit(entry.newValues)),
      ctx?.ip ?? null,
      ctx?.userAgent ?? null,
      ctx?.requestId ?? null,
    ];
    const sql = `INSERT INTO audit_logs(actor_id, actor_email, action, entity_type, entity_id, warehouse_id,
                                        old_values, new_values, ip_address, user_agent, request_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::inet, $10, $11)`;
    if (client) {
      await client.query(sql, params);
    } else {
      await this.db.query(sql, params);
    }
  }

  /** Fire-and-forget variant for security events outside a transaction; never throws. */
  recordSafely(entry: AuditEntry): void {
    this.record(entry).catch((err: unknown) => {
      this.logger.error(`Failed to write audit log ${entry.action}: ${(err as Error).message}`);
    });
  }
}
