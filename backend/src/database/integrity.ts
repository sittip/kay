// File: backend/src/database/integrity.ts
// Stock & asset invariants. Every count must be 0 after any committed write.
import type { TxClient } from './database.service';

export interface IntegrityReport {
  reconciliationMismatches: number;
  assetBalanceMismatches: number;
  negativeBalances: number;
  openAssignmentsWithoutHolder: number;
}

/** Checks the invariants that must hold after any write. All counts must be zero. */
export async function checkIntegrity(client: TxClient): Promise<IntegrityReport> {
  const { rows } = await client.query<{ r: string; a: string; n: string; o: string }>(`
    SELECT (SELECT count(*) FROM v_stock_reconciliation)   AS r,
           (SELECT count(*) FROM v_asset_balance_mismatch) AS a,
           (SELECT count(*) FROM stock_balances WHERE quantity < 0) AS n,
           (SELECT count(*) FROM asset_assignments aa JOIN assets s ON s.id = aa.asset_id
             WHERE aa.returned_at IS NULL
               AND (s.status NOT IN ('ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
                    OR s.current_holder_id IS DISTINCT FROM aa.assignee_id)) AS o`);
  const row = rows[0];
  return {
    reconciliationMismatches: Number(row.r),
    assetBalanceMismatches: Number(row.a),
    negativeBalances: Number(row.n),
    openAssignmentsWithoutHolder: Number(row.o),
  };
}

export function isIntegrityOk(report: IntegrityReport): boolean {
  return Object.values(report).every((v) => v === 0);
}
