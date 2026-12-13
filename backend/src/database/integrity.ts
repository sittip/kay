// File: backend/src/database/integrity.ts
// Stock & asset invariants. Every count must be 0 after any committed write.
import type { TxClient } from './database.service';

export interface IntegrityReport {
  reconciliationMismatches: number;
  assetBalanceMismatches: number;
  negativeBalances: number;
  openAssignmentsWithoutHolder: number;
  /** Open repair requests whose asset status does not follow them, and assets "in repair" without one (V3-E). */
  repairStatusMismatches: number;
  /** Slots where stock on hand differs from the sum of its lots (Phase 3 lots). */
  lotMismatches: number;
}

/** Checks the invariants that must hold after any write. All counts must be zero. */
export async function checkIntegrity(client: TxClient): Promise<IntegrityReport> {
  const { rows } = await client.query<{ r: string; a: string; n: string; o: string; p: string; l: string }>(`
    SELECT (SELECT count(*) FROM v_stock_reconciliation)   AS r,
           (SELECT count(*) FROM v_asset_balance_mismatch) AS a,
           (SELECT count(*) FROM stock_balances WHERE quantity < 0) AS n,
           (SELECT count(*) FROM asset_assignments aa JOIN assets s ON s.id = aa.asset_id
             WHERE aa.returned_at IS NULL
               AND (s.status NOT IN ('ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
                    OR s.current_holder_id IS DISTINCT FROM aa.assignee_id)) AS o,
           (SELECT count(*) FROM repair_requests r JOIN assets s ON s.id = r.asset_id
             WHERE r.status NOT IN ('CLOSED', 'CANCELLED')
               AND (r.status <> 'COMPLETED' OR r.outcome = 'REPAIRED')
               AND s.status::text IS DISTINCT FROM CASE r.status
                     WHEN 'REPAIR_REQUESTED' THEN 'REPAIR_REQUESTED' WHEN 'RECEIVED' THEN 'REPAIR_REQUESTED'
                     WHEN 'UNDER_REPAIR' THEN 'UNDER_REPAIR' WHEN 'WAITING_PARTS' THEN 'WAITING_PARTS'
                     ELSE 'REPAIRED' END)
         + (SELECT count(*) FROM assets s
             WHERE s.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
               AND NOT EXISTS (SELECT 1 FROM repair_requests r WHERE r.asset_id = s.id AND r.status NOT IN ('CLOSED', 'CANCELLED'))) AS p,
           (SELECT count(*) FROM (
              SELECT product_id, location_id, sum(q) AS q FROM (
                SELECT product_id, location_id, quantity AS q FROM stock_balances
                UNION ALL SELECT product_id, location_id, -quantity FROM lot_balances) x
               GROUP BY product_id, location_id HAVING sum(q) <> 0) m) AS l`);
  const row = rows[0];
  return {
    reconciliationMismatches: Number(row.r),
    assetBalanceMismatches: Number(row.a),
    negativeBalances: Number(row.n),
    openAssignmentsWithoutHolder: Number(row.o),
    repairStatusMismatches: Number(row.p),
    lotMismatches: Number(row.l),
  };
}

export function isIntegrityOk(report: IntegrityReport): boolean {
  return Object.values(report).every((v) => v === 0);
}
