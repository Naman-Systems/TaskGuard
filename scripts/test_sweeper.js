/**
 * Inserts a job directly into 'running' status with a locked_at 5 minutes
 * in the past, so the sweeper will reclaim it on the next sweep cycle.
 *
 * Usage:
 *   node scripts/test_sweeper.js
 *   # watch worker logs — sweeper will log: "reclaimed job id=... locked_by=fake-crashed-worker"
 */
require('dotenv').config();
const pool = require('../src/db');

async function main() {
  const result = await pool.query(
    `INSERT INTO jobs (type, payload, status, locked_at, locked_by, attempts)
     VALUES ($1, $2, 'running', NOW() - INTERVAL '5 minutes', $3, 1)
     RETURNING id`,
    [
      'send_email',
      { to: 'sweep-test@example.com', subject: 'Sweeper test' },
      'fake-crashed-worker',
    ]
  );

  const jobId = result.rows[0].id;
  console.log(`inserted stuck running job id=${jobId} locked_by=fake-crashed-worker`);
  console.log('the sweeper will reclaim it within the next sweep cycle (default 30s)');

  await pool.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
