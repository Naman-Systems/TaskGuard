/**
 * Idempotency demo — proves that replaying a dead-letter job never double-writes.
 *
 * Flow:
 *   1. Enqueue idempotent_write with dedup_key="idempotency-test" (max_attempts=1)
 *      → worker runs it, writes one row to side_effects, marks completed
 *   2. Manually call the handler again with the same dedup_key
 *      → handler detects the existing row and skips
 *   3. Assert side_effects has exactly one row for that dedup_key
 *   4. Replay via the enqueue endpoint (duplicate idempotency_key)
 *      → API returns 200 with original job_id, no new row
 *   5. Assert side_effects count unchanged
 *
 * Usage:
 *   node scripts/test_idempotency.js
 *   Requires: DATABASE_URL in env, worker running to process the job.
 */
require('dotenv').config();
const http = require('http');
const pool = require('../src/db');
const idempotentWrite = require('../src/handlers/idempotent_write');

const DEDUP_KEY = `idempotency-test-${Date.now()}`;
const IDEM_KEY  = `enqueue-key-${Date.now()}`;

function post(path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const opts = {
      hostname: 'localhost',
      port: process.env.PORT || 3000,
      path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    };
    const req = http.request(opts, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function waitForStatus(jobId, target, maxMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const { rows } = await pool.query('SELECT status FROM jobs WHERE id = $1', [jobId]);
    if (rows[0]?.status === target) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`job ${jobId} never reached status=${target}`);
}

async function countSideEffects() {
  const { rows } = await pool.query(
    'SELECT COUNT(*) AS n FROM side_effects WHERE dedup_key = $1',
    [DEDUP_KEY]
  );
  return parseInt(rows[0].n, 10);
}

async function assert(label, condition) {
  if (!condition) throw new Error(`FAIL: ${label}`);
  console.log(`  PASS: ${label}`);
}

async function main() {
  console.log(`\nidempotency demo — dedup_key=${DEDUP_KEY}\n`);

  // 1. Enqueue and wait for the worker to complete it
  const enq1 = await post('/jobs/enqueue', {
    type: 'idempotent_write',
    payload: { dedup_key: DEDUP_KEY, value: 99 },
    idempotency_key: IDEM_KEY,
  });
  await assert('enqueue returns 201', enq1.status === 201);
  const jobId = enq1.body.job_id;

  console.log(`  waiting for job ${jobId} to complete...`);
  await waitForStatus(jobId, 'completed');

  await assert('side_effects has exactly one row after first run', await countSideEffects() === 1);

  // 2. Simulate a re-run of the same handler (sweeper-reclaim scenario)
  //    by calling idempotentWrite directly with the same job id and payload
  await idempotentWrite({ id: jobId, payload: { dedup_key: DEDUP_KEY, value: 99 } });
  await assert('side_effects still has one row after handler re-run', await countSideEffects() === 1);

  // 3. Re-enqueue with the same idempotency_key — API should return 200, no new job
  const enq2 = await post('/jobs/enqueue', {
    type: 'idempotent_write',
    payload: { dedup_key: DEDUP_KEY, value: 99 },
    idempotency_key: IDEM_KEY,
  });
  await assert('duplicate enqueue returns 200', enq2.status === 200);
  await assert('duplicate enqueue returns original job_id', enq2.body.job_id === jobId);
  await assert('side_effects unchanged after duplicate enqueue', await countSideEffects() === 1);

  // 4. Simulate a dead-letter replay — new job_id, same payload
  const fakeNewJobId = require('crypto').randomUUID();
  await idempotentWrite({ id: fakeNewJobId, payload: { dedup_key: DEDUP_KEY, value: 99 } });
  await assert('side_effects still one row after simulated replay with new job_id', await countSideEffects() === 1);

  console.log('\nall assertions passed — idempotency holds across re-run and replay\n');
  await pool.end();
}

main().catch((err) => {
  console.error(`\nERROR: ${err.message}\n`);
  process.exit(1);
});
