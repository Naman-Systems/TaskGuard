const { Router } = require('express');
const pool = require('../../db');

const router = Router();

router.post('/enqueue', async (req, res, next) => {
  const { type, payload, priority, scheduled_at, max_attempts, idempotency_key } = req.body;

  if (!type || payload === undefined) {
    return res.status(400).json({ error: 'type and payload are required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const insertResult = await client.query(
      `INSERT INTO jobs (type, payload, priority, scheduled_at, max_attempts, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [
        type,
        JSON.stringify(payload),
        priority ?? 0,
        scheduled_at ?? new Date(),
        max_attempts ?? 3,
        idempotency_key ?? null,
      ]
    );

    await client.query('COMMIT');

    if (insertResult.rows.length > 0) {
      return res.status(201).json({ job_id: insertResult.rows[0].id, status: 'pending' });
    }

    // idempotency_key already existed — return the existing job
    const existing = await pool.query(
      'SELECT id, status FROM jobs WHERE idempotency_key = $1',
      [idempotency_key]
    );

    if (existing.rows.length === 0) {
      // key exists but job was deleted (moved to dead-letter); treat as new enqueue without key
      const fallback = await pool.query(
        `INSERT INTO jobs (type, payload, priority, scheduled_at, max_attempts)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [type, JSON.stringify(payload), priority ?? 0, scheduled_at ?? new Date(), max_attempts ?? 3]
      );
      return res.status(201).json({ job_id: fallback.rows[0].id, status: 'pending' });
    }

    return res.status(200).json({ job_id: existing.rows[0].id, status: existing.rows[0].status });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
