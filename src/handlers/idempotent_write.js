const pool = require('../db');

async function idempotentWrite(job) {
  // dedup_key is a business-level key supplied by the caller in the payload.
  // Using job.id alone would miss dead-letter replays — replay creates a new
  // UUID, so a job_id check would see it as a fresh job and double-write.
  const dedupKey = job.payload.dedup_key || job.id;

  const existing = await pool.query(
    'SELECT id FROM side_effects WHERE dedup_key = $1',
    [dedupKey]
  );

  if (existing.rows.length > 0) {
    console.log(`[idempotent_write] already written for dedup_key=${dedupKey}, skipping`);
    return;
  }

  await pool.query(
    'INSERT INTO side_effects (job_id, dedup_key, data) VALUES ($1, $2, $3)',
    [job.id, dedupKey, job.payload]
  );

  console.log(`[idempotent_write] recorded side effect dedup_key=${dedupKey} job=${job.id}`);
}

module.exports = idempotentWrite;
