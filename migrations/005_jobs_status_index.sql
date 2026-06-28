-- lets the stats query use index-only scans per status bucket
-- instead of a full seq scan across the whole jobs table
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status);
