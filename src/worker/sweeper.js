const pool = require('../db');

const VISIBILITY_TIMEOUT_SEC = parseInt(process.env.VISIBILITY_TIMEOUT_SEC || '120', 10);
const SWEEP_INTERVAL_MS = parseInt(process.env.SWEEP_INTERVAL_MS || '30000', 10);

async function sweep() {
  // RETURNING lets us log exactly which jobs and workers were reclaimed
  // without a separate SELECT — one round-trip.
  const result = await pool.query(
    `UPDATE jobs
     SET status     = 'pending',
         locked_at  = NULL,
         locked_by  = NULL,
         updated_at = NOW()
     WHERE status = 'running'
       AND locked_at < NOW() - ($1 || ' seconds')::INTERVAL
     RETURNING id, type, locked_by, attempts`,
    [VISIBILITY_TIMEOUT_SEC]
  );

  for (const row of result.rows) {
    console.log(
      `sweeper reclaimed job id=${row.id} type=${row.type} ` +
      `locked_by=${row.locked_by} attempts=${row.attempts}`
    );
  }
}

function startSweeper() {
  console.log(
    `sweeper started — visibility timeout=${VISIBILITY_TIMEOUT_SEC}s, ` +
    `sweep interval=${SWEEP_INTERVAL_MS}ms`
  );

  setInterval(async () => {
    try {
      await sweep();
    } catch (err) {
      console.error(`sweeper error: ${err.message}`);
    }
  }, SWEEP_INTERVAL_MS);
}

module.exports = { startSweeper };
