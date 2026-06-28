const { Router } = require('express');
const pool = require('../../db');

const router = Router();

router.get('/stats', async (_req, res, next) => {
  try {
    const result = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'pending' AND scheduled_at <= NOW()) AS pending,
        COUNT(*) FILTER (WHERE status = 'running')                           AS running,
        COUNT(*) FILTER (WHERE status = 'pending' AND scheduled_at > NOW())  AS scheduled,
        COUNT(*) FILTER (WHERE status = 'completed')                         AS completed,
        COUNT(*) FILTER (WHERE status = 'failed')                            AS failed
      FROM jobs
    `);

    const dead = await pool.query('SELECT COUNT(*) AS dead_letter FROM dead_letter_jobs');

    const stats = result.rows[0];
    res.json({
      pending:     parseInt(stats.pending, 10),
      running:     parseInt(stats.running, 10),
      scheduled:   parseInt(stats.scheduled, 10),
      completed:   parseInt(stats.completed, 10),
      failed:      parseInt(stats.failed, 10),
      dead_letter: parseInt(dead.rows[0].dead_letter, 10),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/dead-letter', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT id, original_id, type, payload, attempts, last_error, failed_at
      FROM dead_letter_jobs
      ORDER BY failed_at DESC
      LIMIT 100
    `);
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

router.post('/dead-letter/:id/replay', async (req, res, next) => {
  const { id } = req.params;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const dlRow = await client.query(
      'SELECT * FROM dead_letter_jobs WHERE id = $1',
      [id]
    );

    if (dlRow.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'dead-letter job not found' });
    }

    const dead = dlRow.rows[0];

    // Re-enqueue with a fresh attempt count and new UUID.
    // No idempotency_key — the handler is responsible for its own idempotency
    // (see idempotent_write handler: checks side_effects before writing).
    const newJob = await client.query(
      `INSERT INTO jobs (type, payload, priority, max_attempts)
       VALUES ($1, $2, 0, $3)
       RETURNING id`,
      [dead.type, dead.payload, dead.attempts]
    );

    await client.query('COMMIT');

    console.log(`replayed dead-letter id=${id} as new job id=${newJob.rows[0].id}`);
    res.status(201).json({ job_id: newJob.rows[0].id, status: 'pending' });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
