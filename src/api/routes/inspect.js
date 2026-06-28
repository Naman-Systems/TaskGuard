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

module.exports = router;
