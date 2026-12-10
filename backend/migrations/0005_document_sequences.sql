-- File: backend/migrations/0005_document_sequences.sql
-- Atomic document numbering
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
-- =============================================================================
-- 4. DOCUMENT NUMBERING
-- =============================================================================
CREATE TABLE document_sequences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prefix      text NOT NULL,          -- RCV, ISS, TRF, RTN, ADJ, CNA, REV, CNT, AST
  period      text NOT NULL,          -- YYYYMM ('' for non-periodic e.g. asset codes)
  last_value  bigint NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_document_sequence UNIQUE (prefix, period),
  CONSTRAINT chk_document_sequence_positive CHECK (last_value >= 0)
);

-- Atomic, gap-tolerant number generator: RCV-202612-00001
CREATE OR REPLACE FUNCTION fn_next_document_no(p_prefix text, p_period text DEFAULT to_char(now(), 'YYYYMM'))
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO document_sequences(prefix, period, last_value)
  VALUES (p_prefix, p_period, 1)
  ON CONFLICT (prefix, period)
  DO UPDATE SET last_value = document_sequences.last_value + 1, updated_at = now()
  RETURNING last_value INTO v;
  IF p_period = '' THEN
    RETURN p_prefix || '-' || lpad(v::text, 6, '0');
  END IF;
  RETURN p_prefix || '-' || p_period || '-' || lpad(v::text, 5, '0');
END $$;

-- Down Migration
DROP FUNCTION IF EXISTS fn_next_document_no(text, text);
DROP TABLE IF EXISTS document_sequences;
