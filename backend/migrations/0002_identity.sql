-- File: backend/migrations/0002_identity.sql
-- Roles, departments, users
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
-- =============================================================================
-- 1. IDENTITY & ORGANISATION
-- =============================================================================
CREATE TABLE roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext NOT NULL UNIQUE,     -- SUPER_ADMIN, INVENTORY_ADMIN, WAREHOUSE_STAFF, EMPLOYEE, VIEWER
  name         text   NOT NULL,
  name_th      text,
  description  text,
  permissions  jsonb  NOT NULL DEFAULT '[]'::jsonb,  -- ["stock.in.create", "stock.adjust", ...]
  is_system    boolean NOT NULL DEFAULT false,       -- system roles cannot be deleted
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_roles_permissions_array CHECK (jsonb_typeof(permissions) = 'array')
);

CREATE TABLE departments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext NOT NULL UNIQUE,
  name         text   NOT NULL,
  name_th      text,
  parent_id    uuid REFERENCES departments(id) ON DELETE RESTRICT,
  cost_center  text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_departments_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id   uuid UNIQUE,                -- Supabase auth.users.id (NULL = employee record without login)
  employee_code  citext UNIQUE,
  email          citext UNIQUE,
  full_name      text NOT NULL,
  full_name_th   text,
  phone          text,
  position       text,
  role_id        uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  department_id  uuid REFERENCES departments(id) ON DELETE SET NULL,
  avatar_url     text,
  locale         text NOT NULL DEFAULT 'th',
  is_active      boolean NOT NULL DEFAULT true,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_users_locale CHECK (locale IN ('th', 'en')),
  CONSTRAINT chk_users_login_needs_email CHECK (auth_user_id IS NULL OR email IS NOT NULL)
);
CREATE INDEX idx_users_role        ON users(role_id);
CREATE INDEX idx_users_department  ON users(department_id);
CREATE INDEX idx_users_name_trgm   ON users USING gin (full_name gin_trgm_ops);

CREATE TRIGGER trg_roles_updated_at       BEFORE UPDATE ON roles               FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_departments_updated_at BEFORE UPDATE ON departments         FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_users_updated_at       BEFORE UPDATE ON users               FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Down Migration
DROP TABLE IF EXISTS users, departments, roles;
