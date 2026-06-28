const pool = require('../db');

async function idempotentWrite(job) {
  const existing = await pool.query(
    'SELECT id FROM side_effects WHERE job_id = $1',
    [job.id]
  );

  if (existing.rows.length > 0) {
    console.log(`[idempotent_write] side effect already recorded for job=${job.id}, skipping`);
    return;
  }

  await pool.query(
    'INSERT INTO side_effects (job_id, data) VALUES ($1, $2)',
    [job.id, JSON.stringify(job.payload)]
  );

  console.log(`[idempotent_write] recorded side effect for job=${job.id}`);
}

module.exports = idempotentWrite;
