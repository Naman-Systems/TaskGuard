const pool = require('../db');

const VISIBILITY_TIMEOUT_SEC = parseInt(process.env.VISIBILITY_TIMEOUT_SEC || '120', 10);
const SWEEP_INTERVAL_MS = 30_000;

async function sweep() {
  const result = await pool.query(
    `UPDATE jobs
     SET status     = 'pending',
         locked_at  = NULL,
         locked_by  = NULL,
         updated_at = NOW()
     WHERE status = 'running'
       AND locked_at < NOW() - ($1 || ' seconds')::INTERVAL
     RETURNING id`,
    [VISIBILITY_TIMEOUT_SEC]
  );

  if (result.rowCount > 0) {
    console.log(`sweeper reclaimed ${result.rowCount} stuck job(s)`);
  }
}

function startSweeper() {
  console.log(`sweeper started, visibility timeout=${VISIBILITY_TIMEOUT_SEC}s`);
  setInterval(async () => {
    try {
      await sweep();
    } catch (err) {
      console.error(`sweeper error: ${err.message}`);
    }
  }, SWEEP_INTERVAL_MS);
}

module.exports = { startSweeper };
