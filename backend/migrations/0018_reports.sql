-- File: backend/migrations/0018_reports.sql
-- Phase 9: dashboard & reports.
--   * report_jobs: background (asynchronous) report exports. The API inserts a QUEUED job, a worker in
--     the API process claims it (FOR UPDATE SKIP LOCKED, so several API instances can share the queue),
--     renders the file and stores it in content until expires_at. The warehouse scope of the requester is
--     frozen into scope when the job is created, so a job always reports what its creator could see.
--   * stock_ledger(posted_at): date-range reports over every warehouse (stock movement, valuation as of
--     a date) without a sequential scan of the ledger.
-- Mirrored in docs/database/schema.sql (section 16).

-- Up Migration
CREATE TABLE report_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_key    varchar(50)  NOT NULL,
  format        varchar(10)  NOT NULL,
  params        jsonb        NOT NULL DEFAULT '{}'::jsonb,
  scope         jsonb        NOT NULL,
  locale        varchar(5)   NOT NULL DEFAULT 'th',
  status        varchar(20)  NOT NULL DEFAULT 'QUEUED',
  row_count     integer,
  file_name     varchar(200),
  mime_type     varchar(100),
  file_size     integer,
  content       bytea,
  error_code    varchar(60),
  error_message text,
  created_by    uuid         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  expires_at    timestamptz  NOT NULL DEFAULT now() + interval '1 day',
  CONSTRAINT chk_report_jobs_format CHECK (format IN ('xlsx', 'pdf')),
  CONSTRAINT chk_report_jobs_status CHECK (status IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED')),
  CONSTRAINT chk_report_jobs_done CHECK (status <> 'DONE' OR (content IS NOT NULL AND file_name IS NOT NULL AND finished_at IS NOT NULL)),
  CONSTRAINT chk_report_jobs_rows CHECK (row_count IS NULL OR row_count >= 0)
);
COMMENT ON TABLE report_jobs IS 'Background report exports (xlsx / pdf); files kept until expires_at';
CREATE INDEX idx_report_jobs_user ON report_jobs (created_by, created_at DESC);
CREATE INDEX idx_report_jobs_queue ON report_jobs (created_at) WHERE status = 'QUEUED';
CREATE INDEX idx_report_jobs_expires ON report_jobs (expires_at);

CREATE INDEX idx_ledger_posted_at ON stock_ledger (posted_at);

-- Down Migration
DROP INDEX IF EXISTS idx_ledger_posted_at;
DROP TABLE IF EXISTS report_jobs;
