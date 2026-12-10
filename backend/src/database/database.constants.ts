// File: backend/src/database/database.constants.ts
export const PG_POOL = Symbol('PG_POOL');

/** OIDs of PostgreSQL types whose default node-postgres parsing we override. */
export const PG_TYPE_OID = {
  INT8: 20,
  NUMERIC: 1700,
  DATE: 1082,
} as const;
