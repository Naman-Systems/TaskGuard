-- job_id deduplication only covers re-runs of the same job.
-- Dead-letter replay creates a new job_id, so the handler needs
-- a business-level key that survives across job ids.
ALTER TABLE side_effects ADD COLUMN IF NOT EXISTS dedup_key TEXT UNIQUE;
