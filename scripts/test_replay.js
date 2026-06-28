/**
 * End-to-end replay test:
 *   1. enqueue a failing_job (max_attempts=1 so it dead-letters immediately)
 *   2. poll until it appears in dead_letter_jobs
 *   3. call POST /queue/dead-letter/:id/replay
 *   4. confirm the new job is pending
 *
 * Usage:
 *   node scripts/test_replay.js
 *
 * Requires the api and worker to be running (docker-compose up).
 */
require('dotenv').config();
const http = require('http');
const pool = require('../src/db');

const API_BASE = `http://localhost:${process.env.PORT || 3000}`;

function post(path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const options = {
      hostname: 'localhost',
      port: process.env.PORT || 3000,
      path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    };
    const req = http.request(options, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function waitForDeadLetter(originalJobId, maxWaitMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const { rows } = await pool.query(
      'SELECT id FROM dead_letter_jobs WHERE original_id = $1',
      [originalJobId]
    );
    if (rows.length > 0) return rows[0].id;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`job ${originalJobId} never reached dead-letter within ${maxWaitMs}ms`);
}

async function main() {
  // 1. enqueue a job that will always fail, with max_attempts=1
  const enqueue = await post('/jobs/enqueue', {
    type: 'failing_job',
    payload: { reason: 'replay test failure' },
    max_attempts: 1,
  });

  if (enqueue.status !== 201) throw new Error(`enqueue failed: ${JSON.stringify(enqueue)}`);
  const jobId = enqueue.body.job_id;
  console.log(`enqueued failing_job id=${jobId}`);

  // 2. wait for it to land in dead_letter_jobs
  console.log('waiting for job to exhaust retries and enter dead-letter...');
  const dlId = await waitForDeadLetter(jobId);
  console.log(`job is in dead-letter id=${dlId}`);

  // 3. replay it
  const replay = await post(`/queue/dead-letter/${dlId}/replay`, {});
  if (replay.status !== 201) throw new Error(`replay failed: ${JSON.stringify(replay)}`);
  const newJobId = replay.body.job_id;
  console.log(`replayed as new job id=${newJobId}`);

  // 4. confirm it is pending
  const { rows } = await pool.query('SELECT status FROM jobs WHERE id = $1', [newJobId]);
  const status = rows[0]?.status;
  console.log(`new job status=${status}`);
  if (status !== 'pending' && status !== 'running' && status !== 'completed') {
    throw new Error(`unexpected status: ${status}`);
  }

  console.log('replay test passed');
  await pool.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
