/**
 * Enqueues a failing_job with max_attempts=3 so you can watch the full
 * retry-then-dead-letter cycle.  Run the worker alongside to see it fire.
 *
 * Usage:
 *   node scripts/test_retry.js
 *   # then watch worker logs: retrying → retrying → dead-letter
 */
require('dotenv').config();
const pool = require('../src/db');

async function main() {
  const result = await pool.query(
    `INSERT INTO jobs (type, payload, priority, max_attempts)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [
      'failing_job',
      JSON.stringify({ reason: 'simulated downstream outage' }),
      0,
      3,
    ]
  );

  const jobId = result.rows[0].id;
  console.log(`enqueued failing_job id=${jobId} max_attempts=3`);
  console.log('watch worker logs — it will retry twice then land in dead_letter_jobs');

  await pool.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
