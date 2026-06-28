-- needed for the dead-letter list endpoint (order by most recent failures)
CREATE INDEX IF NOT EXISTS idx_dlj_failed_at ON dead_letter_jobs (failed_at DESC);

-- useful for filtering dead-letter jobs by job type
CREATE INDEX IF NOT EXISTS idx_dlj_type ON dead_letter_jobs (type);

-- lets you trace a dead-letter record back to its original job id
CREATE INDEX IF NOT EXISTS idx_dlj_original_id ON dead_letter_jobs (original_id);
