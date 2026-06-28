const pool = require('../db');

async function claimJob(workerId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const result = await client.query(`
      SELECT id, type, payload, attempts, max_attempts
      FROM jobs
      WHERE status = 'pending'
        AND scheduled_at <= NOW()
      ORDER BY priority DESC, scheduled_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `);

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    const job = result.rows[0];

    await client.query(
      `UPDATE jobs
       SET status    = 'running',
           locked_at = NOW(),
           locked_by = $1,
           attempts  = attempts + 1,
           updated_at = NOW()
       WHERE id = $2`,
      [workerId, job.id]
    );

    await client.query('COMMIT');

    return { ...job, attempts: job.attempts + 1 };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { claimJob };
