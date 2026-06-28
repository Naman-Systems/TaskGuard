const pool = require('../db');

const BASE_DELAY_MS = parseInt(process.env.BASE_RETRY_DELAY_MS || '5000', 10);
const MAX_DELAY_MS = parseInt(process.env.MAX_RETRY_DELAY_MS || '300000', 10);

// ±25% jitter on top of the exponential delay.
// Without jitter, all workers retrying the same broken downstream
// reschedule to the exact same timestamp — a mini retry storm.
function backoffMs(attempt) {
  const base = Math.min(BASE_DELAY_MS * Math.pow(2, attempt - 1), MAX_DELAY_MS);
  const jitter = 1 + (Math.random() * 0.5 - 0.25);
  return Math.floor(base * jitter);
}

async function handleFailure(job, err) {
  if (job.attempts < job.max_attempts) {
    const delayMs = backoffMs(job.attempts);
    const scheduledAt = new Date(Date.now() + delayMs);

    await pool.query(
      `UPDATE jobs
       SET status       = 'pending',
           scheduled_at = $1,
           last_error   = $2,
           locked_at    = NULL,
           locked_by    = NULL,
           updated_at   = NOW()
       WHERE id = $3`,
      [scheduledAt, err.message, job.id]
    );

    console.log(
      `retrying job id=${job.id} attempt=${job.attempts}/${job.max_attempts} delay=${delayMs}ms`
    );
  } else {
    await moveToDeadLetter(job, err);
  }
}

async function moveToDeadLetter(job, err) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO dead_letter_jobs (original_id, type, payload, attempts, last_error)
       VALUES ($1, $2, $3, $4, $5)`,
      [job.id, job.type, job.payload, job.attempts, err.message]
    );

    await client.query('DELETE FROM jobs WHERE id = $1', [job.id]);

    await client.query('COMMIT');
    console.log(`job exhausted retries, moved to dead-letter id=${job.id} type=${job.type}`);
  } catch (dbErr) {
    await client.query('ROLLBACK');
    throw dbErr;
  } finally {
    client.release();
  }
}

module.exports = { handleFailure };
