/**
 * Multi-worker concurrency test.
 *
 * Enqueues N idempotent_write jobs (each with a unique dedup_key), then
 * waits for all to complete and checks that side_effects has exactly N rows.
 * Run while docker-compose is scaled to 3+ workers to prove SELECT FOR UPDATE
 * SKIP LOCKED prevents any job from being processed twice.
 *
 * Usage:
 *   docker-compose up --scale worker=3 -d
 *   node scripts/test_multi_worker.js
 */
require('dotenv').config();
const http = require('http');
const pool = require('../src/db');

const JOB_COUNT = 20;
const BATCH_ID  = Date.now();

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

async function waitAllCompleted(jobIds, maxMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const { rows } = await pool.query(
      `SELECT COUNT(*) AS n FROM jobs
       WHERE id = ANY($1) AND status = 'completed'`,
      [jobIds]
    );
    if (parseInt(rows[0].n, 10) === jobIds.length) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`not all jobs completed within ${maxMs}ms`);
}

async function main() {
  console.log(`\nenqueuing ${JOB_COUNT} jobs for batch ${BATCH_ID}...\n`);

  const jobIds = [];
  const dedupKeys = [];

  for (let i = 0; i < JOB_COUNT; i++) {
    const dedupKey = `multi-worker-${BATCH_ID}-${i}`;
    const res = await post('/jobs/enqueue', {
      type: 'idempotent_write',
      payload: { dedup_key: dedupKey, batch: BATCH_ID, index: i },
    });
    if (res.status !== 201) throw new Error(`enqueue failed: ${JSON.stringify(res.body)}`);
    jobIds.push(res.body.job_id);
    dedupKeys.push(dedupKey);
  }

  console.log(`enqueued ${jobIds.length} jobs, waiting for all to complete...`);
  await waitAllCompleted(jobIds);
  console.log('all jobs completed\n');

  // Each job must have written exactly one side-effect row
  const { rows } = await pool.query(
    'SELECT COUNT(*) AS n FROM side_effects WHERE dedup_key = ANY($1)',
    [dedupKeys]
  );
  const written = parseInt(rows[0].n, 10);

  console.log(`side_effects rows written: ${written} / ${JOB_COUNT}`);

  if (written !== JOB_COUNT) {
    throw new Error(`FAIL: expected ${JOB_COUNT} rows, got ${written} — possible double-processing`);
  }

  console.log('PASS: every job processed exactly once across all workers\n');
  await pool.end();
}

main().catch((err) => {
  console.error(`\nERROR: ${err.message}\n`);
  process.exit(1);
});
