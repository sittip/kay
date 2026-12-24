-- Up Migration
-- Set-returning helpers so policies run them once per statement (hashed subplan), not once per row.
CREATE FUNCTION jtrip.my_trip_ids(p_min jtrip.member_role DEFAULT 'VIEWER') RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT m.trip_id FROM jtrip.trip_members m JOIN jtrip.trips t ON t.id = m.trip_id AND t.deleted_at IS NULL
  WHERE m.user_id = jtrip.current_user_id() AND m.status = 'ACTIVE' AND m.role <= p_min $$;
CREATE FUNCTION jtrip.my_member_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT m.id FROM jtrip.trip_members m WHERE m.user_id = jtrip.current_user_id() AND m.status = 'ACTIVE' $$;

-- The creator becomes OWNER in the same statement; no policy lets anybody insert memberships directly.
CREATE FUNCTION jtrip.add_trip_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO jtrip.trip_members (trip_id, user_id, role) VALUES (NEW.id, NEW.created_by, 'OWNER');
  RETURN NULL;
END $$;
CREATE TRIGGER trips_add_owner AFTER INSERT ON jtrip.trips FOR EACH ROW EXECUTE FUNCTION jtrip.add_trip_owner();

CREATE FUNCTION jtrip.write_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'token_hash' END;
  n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'token_hash' END;
  r jsonb := coalesce(n, o);
  v_private_member uuid;
  v_expense uuid;
  v_private_to uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND (o - 'updated_at') = (n - 'updated_at') THEN RETURN NULL; END IF;

  IF TG_TABLE_NAME = 'expenses' THEN
    v_private_member := CASE WHEN n->>'type' = 'PERSONAL' THEN (n->>'paid_by')::uuid
                             WHEN o->>'type' = 'PERSONAL' THEN (o->>'paid_by')::uuid END;
  ELSIF TG_TABLE_NAME = 'shopping_items' THEN v_private_member := (r->>'member_id')::uuid;
  ELSIF TG_TABLE_NAME = 'trip_budgets' THEN v_private_member := (r->>'member_id')::uuid;
  ELSIF TG_TABLE_NAME = 'cash_wallets' THEN
    IF NOT coalesce((o->>'is_shared')::boolean, true) OR NOT coalesce((n->>'is_shared')::boolean, true) THEN
      v_private_member := (r->>'owner_member_id')::uuid;
    END IF;
  ELSIF TG_TABLE_NAME = 'cash_transactions' THEN
    SELECT w.owner_member_id INTO v_private_member FROM jtrip.cash_wallets w WHERE w.id = (r->>'wallet_id')::uuid AND NOT w.is_shared;
    v_expense := (r->>'expense_id')::uuid;
  ELSIF TG_TABLE_NAME IN ('expense_splits', 'expense_attachments', 'transport_expenses') THEN
    v_expense := (r->>'expense_id')::uuid;
  END IF;
  IF v_private_member IS NULL AND v_expense IS NOT NULL THEN
    SELECT e.paid_by INTO v_private_member FROM jtrip.expenses e WHERE e.id = v_expense AND e.type = 'PERSONAL';
  END IF;
  IF v_private_member IS NOT NULL THEN
    SELECT m.user_id INTO v_private_to FROM jtrip.trip_members m WHERE m.id = v_private_member;
  END IF;

  INSERT INTO jtrip.audit_logs (trip_id, actor_id, action, entity_type, entity_id, old_data, new_data, private_to)
  VALUES (CASE WHEN TG_TABLE_NAME = 'trips' THEN (r->>'id')::uuid ELSE (r->>'trip_id')::uuid END,
          jtrip.current_user_id(), TG_OP, TG_TABLE_NAME, (r->>'id')::uuid, o, n, v_private_to);
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['trips', 'trip_members', 'trip_invitations', 'trip_budgets', 'expenses', 'expense_splits', 'expense_attachments',
                           'transport_expenses', 'settlements', 'cash_wallets', 'cash_transactions', 'shopping_items'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON jtrip.%I FOR EACH ROW EXECUTE FUNCTION jtrip.write_audit()', t || '_audit', t);
  END LOOP;
  -- Trip-owned rows only: system defaults and market rates have no trip.
  FOREACH t IN ARRAY ARRAY['expense_categories', 'payment_methods'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON jtrip.%I FOR EACH ROW WHEN (NEW.trip_id IS NOT NULL) EXECUTE FUNCTION jtrip.write_audit()', t || '_audit', t);
  END LOOP;
  CREATE TRIGGER exchange_rates_audit AFTER INSERT ON jtrip.exchange_rates FOR EACH ROW WHEN (NEW.trip_id IS NOT NULL) EXECUTE FUNCTION jtrip.write_audit();
  FOREACH t IN ARRAY ARRAY['profiles', 'trips', 'trip_members', 'trip_invitations', 'expense_categories', 'payment_methods', 'cash_wallets', 'expenses',
                           'transport_expenses', 'trip_budgets', 'settlements', 'shopping_items'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON jtrip.%I FOR EACH ROW EXECUTE FUNCTION jtrip.touch_updated_at()', t || '_touch', t);
  END LOOP;
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'jtrip' LOOP
    EXECUTE format('ALTER TABLE jtrip.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- Least privilege: nothing is ever hard-deleted by the API except the split rows it replaces.
GRANT SELECT ON ALL TABLES IN SCHEMA jtrip TO jtrip_api;
GRANT INSERT, UPDATE ON jtrip.profiles, jtrip.trips, jtrip.trip_invitations, jtrip.expense_categories, jtrip.payment_methods, jtrip.cash_wallets,
  jtrip.expenses, jtrip.transport_expenses, jtrip.trip_budgets, jtrip.settlements, jtrip.cash_transactions, jtrip.shopping_items,
  jtrip.expense_attachments TO jtrip_api;
GRANT INSERT, DELETE ON jtrip.expense_splits TO jtrip_api;
GRANT INSERT ON jtrip.exchange_rates, jtrip.notifications TO jtrip_api;
GRANT UPDATE (role, status, removed_at) ON jtrip.trip_members TO jtrip_api;
GRANT UPDATE (read_at) ON jtrip.notifications TO jtrip_api;

CREATE POLICY currencies_read ON jtrip.currencies FOR SELECT TO jtrip_api USING (true);

CREATE POLICY profiles_read   ON jtrip.profiles FOR SELECT TO jtrip_api USING (id = jtrip.current_user_id() OR jtrip.shares_trip_with(id));
CREATE POLICY profiles_insert ON jtrip.profiles FOR INSERT TO jtrip_api WITH CHECK (id = jtrip.current_user_id());
CREATE POLICY profiles_update ON jtrip.profiles FOR UPDATE TO jtrip_api USING (id = jtrip.current_user_id());

CREATE POLICY trips_read   ON jtrip.trips FOR SELECT TO jtrip_api USING (id IN (SELECT jtrip.my_trip_ids()));
CREATE POLICY trips_insert ON jtrip.trips FOR INSERT TO jtrip_api WITH CHECK (created_by = jtrip.current_user_id());
CREATE POLICY trips_update ON jtrip.trips FOR UPDATE TO jtrip_api USING (id IN (SELECT jtrip.my_trip_ids('ADMIN')))
  WITH CHECK (id IN (SELECT jtrip.my_trip_ids('ADMIN')) AND (deleted_at IS NULL OR id IN (SELECT jtrip.my_trip_ids('OWNER'))));

CREATE POLICY members_read   ON jtrip.trip_members FOR SELECT TO jtrip_api USING (trip_id IN (SELECT jtrip.my_trip_ids()));
-- Both policies apply to an update, and one's USING can combine with the other's WITH CHECK,
-- so each WITH CHECK has to be complete on its own.
CREATE POLICY members_manage ON jtrip.trip_members FOR UPDATE TO jtrip_api
  USING (role <> 'OWNER' AND trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')))
  WITH CHECK (role <> 'OWNER' AND trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')));
CREATE POLICY members_leave  ON jtrip.trip_members FOR UPDATE TO jtrip_api
  USING (role <> 'OWNER' AND user_id = jtrip.current_user_id()) WITH CHECK (status = 'REMOVED' AND user_id = jtrip.current_user_id());

CREATE POLICY invitations_read   ON jtrip.trip_invitations FOR SELECT TO jtrip_api USING (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')));
CREATE POLICY invitations_insert ON jtrip.trip_invitations FOR INSERT TO jtrip_api WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')) AND invited_by = jtrip.current_user_id());
CREATE POLICY invitations_update ON jtrip.trip_invitations FOR UPDATE TO jtrip_api USING (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')));

CREATE POLICY categories_read   ON jtrip.expense_categories FOR SELECT TO jtrip_api USING (trip_id IS NULL OR trip_id IN (SELECT jtrip.my_trip_ids()));
CREATE POLICY categories_insert ON jtrip.expense_categories FOR INSERT TO jtrip_api WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')));
CREATE POLICY categories_update ON jtrip.expense_categories FOR UPDATE TO jtrip_api USING (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')));
CREATE POLICY methods_read   ON jtrip.payment_methods FOR SELECT TO jtrip_api USING (trip_id IS NULL OR trip_id IN (SELECT jtrip.my_trip_ids()));
CREATE POLICY methods_insert ON jtrip.payment_methods FOR INSERT TO jtrip_api WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')));
CREATE POLICY methods_update ON jtrip.payment_methods FOR UPDATE TO jtrip_api USING (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')));
CREATE POLICY rates_read   ON jtrip.exchange_rates FOR SELECT TO jtrip_api USING (trip_id IS NULL OR trip_id IN (SELECT jtrip.my_trip_ids()));
CREATE POLICY rates_insert ON jtrip.exchange_rates FOR INSERT TO jtrip_api
  WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')) AND created_by = jtrip.current_user_id());

-- A PERSONAL expense exists only for the traveler who paid it: not even the trip owner can read it.
CREATE POLICY expenses_read ON jtrip.expenses FOR SELECT TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids()) AND (type = 'SHARED' OR paid_by IN (SELECT jtrip.my_member_ids())));
CREATE POLICY expenses_insert ON jtrip.expenses FOR INSERT TO jtrip_api
  WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND created_by = jtrip.current_user_id()
              AND (type = 'SHARED' OR paid_by IN (SELECT jtrip.my_member_ids())));
CREATE POLICY expenses_update ON jtrip.expenses FOR UPDATE TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND (type = 'SHARED' OR paid_by IN (SELECT jtrip.my_member_ids()))
         AND (created_by = jtrip.current_user_id() OR paid_by IN (SELECT jtrip.my_member_ids()) OR trip_id IN (SELECT jtrip.my_trip_ids('ADMIN'))))
  WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND (type = 'SHARED' OR paid_by IN (SELECT jtrip.my_member_ids())));

-- Children of an expense inherit its visibility: the subquery is itself subject to expenses_read.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expense_splits', 'expense_attachments', 'transport_expenses'] LOOP
    EXECUTE format('CREATE POLICY %I ON jtrip.%I FOR SELECT TO jtrip_api USING (EXISTS (SELECT 1 FROM jtrip.expenses e WHERE e.id = expense_id))', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON jtrip.%I FOR INSERT TO jtrip_api WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids(''EDITOR'')) AND EXISTS (SELECT 1 FROM jtrip.expenses e WHERE e.id = expense_id))', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON jtrip.%I FOR UPDATE TO jtrip_api USING (trip_id IN (SELECT jtrip.my_trip_ids(''EDITOR'')) AND EXISTS (SELECT 1 FROM jtrip.expenses e WHERE e.id = expense_id))', t || '_update', t);
  END LOOP;
END $$;
CREATE POLICY expense_splits_delete ON jtrip.expense_splits FOR DELETE TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND EXISTS (SELECT 1 FROM jtrip.expenses e WHERE e.id = expense_id));

CREATE POLICY wallets_read ON jtrip.cash_wallets FOR SELECT TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids()) AND (is_shared OR owner_member_id IN (SELECT jtrip.my_member_ids())));
CREATE POLICY wallets_insert ON jtrip.cash_wallets FOR INSERT TO jtrip_api
  WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND owner_member_id IN (SELECT jtrip.my_member_ids()));
CREATE POLICY wallets_update ON jtrip.cash_wallets FOR UPDATE TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND owner_member_id IN (SELECT jtrip.my_member_ids()));
CREATE POLICY cash_tx_read ON jtrip.cash_transactions FOR SELECT TO jtrip_api
  USING (EXISTS (SELECT 1 FROM jtrip.cash_wallets w WHERE w.id = wallet_id));
CREATE POLICY cash_tx_insert ON jtrip.cash_transactions FOR INSERT TO jtrip_api
  WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND EXISTS (SELECT 1 FROM jtrip.cash_wallets w WHERE w.id = wallet_id));
CREATE POLICY cash_tx_update ON jtrip.cash_transactions FOR UPDATE TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND EXISTS (SELECT 1 FROM jtrip.cash_wallets w WHERE w.id = wallet_id));

CREATE POLICY budgets_read ON jtrip.trip_budgets FOR SELECT TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids()) AND (scope <> 'INDIVIDUAL' OR member_id IN (SELECT jtrip.my_member_ids())));
CREATE POLICY budgets_insert ON jtrip.trip_budgets FOR INSERT TO jtrip_api
  WITH CHECK (CASE WHEN scope = 'INDIVIDUAL' THEN trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND member_id IN (SELECT jtrip.my_member_ids())
                   ELSE trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')) END);
CREATE POLICY budgets_update ON jtrip.trip_budgets FOR UPDATE TO jtrip_api
  USING (CASE WHEN scope = 'INDIVIDUAL' THEN trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND member_id IN (SELECT jtrip.my_member_ids())
              ELSE trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')) END);

CREATE POLICY settlements_read ON jtrip.settlements FOR SELECT TO jtrip_api USING (trip_id IN (SELECT jtrip.my_trip_ids()));
CREATE POLICY settlements_insert ON jtrip.settlements FOR INSERT TO jtrip_api
  WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND created_by = jtrip.current_user_id()
    AND (from_member_id IN (SELECT jtrip.my_member_ids()) OR to_member_id IN (SELECT jtrip.my_member_ids()) OR trip_id IN (SELECT jtrip.my_trip_ids('ADMIN'))));
CREATE POLICY settlements_update ON jtrip.settlements FOR UPDATE TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR'))
    AND (from_member_id IN (SELECT jtrip.my_member_ids()) OR to_member_id IN (SELECT jtrip.my_member_ids()) OR trip_id IN (SELECT jtrip.my_trip_ids('ADMIN'))));

CREATE POLICY shopping_all ON jtrip.shopping_items FOR SELECT TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids()) AND member_id IN (SELECT jtrip.my_member_ids()));
CREATE POLICY shopping_insert ON jtrip.shopping_items FOR INSERT TO jtrip_api
  WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND member_id IN (SELECT jtrip.my_member_ids()));
CREATE POLICY shopping_update ON jtrip.shopping_items FOR UPDATE TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids('EDITOR')) AND member_id IN (SELECT jtrip.my_member_ids()));

CREATE POLICY notifications_read   ON jtrip.notifications FOR SELECT TO jtrip_api USING (user_id = jtrip.current_user_id());
CREATE POLICY notifications_update ON jtrip.notifications FOR UPDATE TO jtrip_api USING (user_id = jtrip.current_user_id());
CREATE POLICY notifications_insert ON jtrip.notifications FOR INSERT TO jtrip_api WITH CHECK (trip_id IN (SELECT jtrip.my_trip_ids()));

CREATE POLICY audit_read ON jtrip.audit_logs FOR SELECT TO jtrip_api
  USING (trip_id IN (SELECT jtrip.my_trip_ids())
    AND CASE WHEN private_to IS NOT NULL THEN private_to = jtrip.current_user_id()
             ELSE actor_id = jtrip.current_user_id() OR trip_id IN (SELECT jtrip.my_trip_ids('ADMIN')) END);

-- Down Migration
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT policyname, tablename FROM pg_policies WHERE schemaname = 'jtrip' LOOP
    EXECUTE format('DROP POLICY %I ON jtrip.%I', r.policyname, r.tablename);
  END LOOP;
  FOR r IN SELECT t.tgname, c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'jtrip' AND (t.tgname LIKE '%\_audit' OR t.tgname LIKE '%\_touch' OR t.tgname = 'trips_add_owner') LOOP
    EXECUTE format('DROP TRIGGER %I ON jtrip.%I', r.tgname, r.relname);
  END LOOP;
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'jtrip' LOOP
    EXECUTE format('ALTER TABLE jtrip.%I DISABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA jtrip FROM jtrip_api;
DROP FUNCTION jtrip.write_audit(), jtrip.add_trip_owner(), jtrip.my_member_ids(), jtrip.my_trip_ids(jtrip.member_role);
