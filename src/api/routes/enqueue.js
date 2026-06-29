const { Router } = require('express');
const pool = require('../../db');

const router = Router();

const MAX_ATTEMPTS_LIMIT = 20;
const PRIORITY_MIN = -100;
const PRIORITY_MAX = 100;

router.post('/enqueue', async (req, res, next) => {
  const { type, payload, priority, scheduled_at, max_attempts, idempotency_key } = req.body;

  if (!type || typeof type !== 'string' || type.trim().length === 0) {
    return res.status(400).json({ error: 'type is required and must be a non-empty string' });
  }
  if (payload === undefined || payload === null) {
    return res.status(400).json({ error: 'payload is required' });
  }
  if (priority !== undefined && (typeof priority !== 'number' || !Number.isInteger(priority) || priority < PRIORITY_MIN || priority > PRIORITY_MAX)) {
    return res.status(400).json({ error: `priority must be an integer between ${PRIORITY_MIN} and ${PRIORITY_MAX}` });
  }
  if (max_attempts !== undefined && (typeof max_attempts !== 'number' || !Number.isInteger(max_attempts) || max_attempts < 1 || max_attempts > MAX_ATTEMPTS_LIMIT)) {
    return res.status(400).json({ error: `max_attempts must be an integer between 1 and ${MAX_ATTEMPTS_LIMIT}` });
  }
  if (scheduled_at !== undefined && isNaN(Date.parse(scheduled_at))) {
    return res.status(400).json({ error: 'scheduled_at must be a valid ISO 8601 date string' });
  }
  if (idempotency_key !== undefined && (typeof idempotency_key !== 'string' || idempotency_key.length > 255)) {
    return res.status(400).json({ error: 'idempotency_key must be a string of at most 255 characters' });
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
        type.trim(),
        payload,
        priority ?? 0,
        scheduled_at ? new Date(scheduled_at) : new Date(),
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
        [type.trim(), payload, priority ?? 0, scheduled_at ? new Date(scheduled_at) : new Date(), max_attempts ?? 3]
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
