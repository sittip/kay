-- File: ops/backup/integrity.sql
-- Same invariants as backend/src/database/integrity.ts; prints the number of violations (0 = OK).
SELECT (SELECT count(*) FROM v_stock_reconciliation)
     + (SELECT count(*) FROM v_asset_balance_mismatch)
     + (SELECT count(*) FROM stock_balances WHERE quantity < 0)
     + (SELECT count(*) FROM asset_assignments aa JOIN assets s ON s.id = aa.asset_id
         WHERE aa.returned_at IS NULL
           AND (s.status NOT IN ('ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
                OR s.current_holder_id IS DISTINCT FROM aa.assignee_id))
     + (SELECT count(*) FROM repair_requests r JOIN assets s ON s.id = r.asset_id
         WHERE r.status NOT IN ('CLOSED', 'CANCELLED')
           AND (r.status <> 'COMPLETED' OR r.outcome = 'REPAIRED')
           AND s.status::text IS DISTINCT FROM CASE r.status
                 WHEN 'REPAIR_REQUESTED' THEN 'REPAIR_REQUESTED' WHEN 'RECEIVED' THEN 'REPAIR_REQUESTED'
                 WHEN 'UNDER_REPAIR' THEN 'UNDER_REPAIR' WHEN 'WAITING_PARTS' THEN 'WAITING_PARTS'
                 ELSE 'REPAIRED' END)
     + (SELECT count(*) FROM assets s
         WHERE s.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
           AND NOT EXISTS (SELECT 1 FROM repair_requests r WHERE r.asset_id = s.id AND r.status NOT IN ('CLOSED', 'CANCELLED')));
