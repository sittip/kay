-- ASSET HUB Phase 6: CSV export of reports. Background export jobs (report_jobs) may now produce CSV files
-- besides Excel and PDF. Nothing else changes; existing jobs keep their format.

-- Up Migration
ALTER TABLE report_jobs DROP CONSTRAINT chk_report_jobs_format;
ALTER TABLE report_jobs ADD CONSTRAINT chk_report_jobs_format CHECK (format IN ('xlsx', 'csv', 'pdf'));

-- Down Migration
-- CSV jobs cannot exist under the old rule: they are temporary files (expires_at), so drop them first.
DELETE FROM report_jobs WHERE format = 'csv';
ALTER TABLE report_jobs DROP CONSTRAINT chk_report_jobs_format;
ALTER TABLE report_jobs ADD CONSTRAINT chk_report_jobs_format CHECK (format IN ('xlsx', 'pdf'));
