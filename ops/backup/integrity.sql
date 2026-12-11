-- File: ops/backup/integrity.sql
-- Same invariants as backend/src/database/integrity.ts; prints the number of violations (0 = OK).
SELECT (SELECT count(*) FROM v_stock_reconciliation)
     + (SELECT count(*) FROM v_asset_balance_mismatch)
     + (SELECT count(*) FROM stock_balances WHERE quantity < 0)
     + (SELECT count(*) FROM asset_assignments aa JOIN assets s ON s.id = aa.asset_id
         WHERE aa.returned_at IS NULL AND (s.status <> 'ASSIGNED' OR s.current_holder_id IS DISTINCT FROM aa.assignee_id));
