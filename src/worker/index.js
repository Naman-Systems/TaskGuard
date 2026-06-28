require('dotenv').config();
const { claimJob } = require('./claim');
const { execute } = require('./execute');
const { handleFailure } = require('./retry');
const { startSweeper } = require('./sweeper');
const pool = require('../db');

const os = require('os');
// WORKER_ID falls back to hostname so scaled containers (--scale worker=N)
// each get a unique identity in locked_by without manual env overrides.
const WORKER_ID = process.env.WORKER_ID || `${os.hostname()}-${process.pid}`;
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS || '1000', 10);

async function markCompleted(jobId) {
  await pool.query(
    `UPDATE jobs SET status = 'completed', updated_at = NOW() WHERE id = $1`,
    [jobId]
  );
}

async function tick() {
  const job = await claimJob(WORKER_ID);
  if (!job) return;

  console.log(`claimed job id=${job.id} type=${job.type} attempt=${job.attempts}`);

  try {
    await execute(job);
    await markCompleted(job.id);
    console.log(`completed job id=${job.id}`);
  } catch (err) {
    console.error(`job failed id=${job.id} error=${err.message}`);
    await handleFailure(job, err);
  }
}

async function start() {
  console.log(`worker ${WORKER_ID} starting, poll interval ${POLL_INTERVAL_MS}ms`);
  startSweeper();

  const poll = async () => {
    try {
      await tick();
    } catch (err) {
      console.error(`poll error: ${err.message}`);
    } finally {
      setTimeout(poll, POLL_INTERVAL_MS);
    }
  };

  poll();
}

start();
