CREATE TABLE IF NOT EXISTS dead_letter_jobs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  original_id UUID NOT NULL,
  type        TEXT NOT NULL,
  payload     JSONB NOT NULL,
  attempts    INTEGER NOT NULL,
  last_error  TEXT,
  failed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
