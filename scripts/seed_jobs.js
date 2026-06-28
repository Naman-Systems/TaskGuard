require('dotenv').config();
const pool = require('../src/db');

const jobs = [
  {
    type: 'send_email',
    payload: { to: 'alice@example.com', subject: 'Welcome', body: 'Thanks for signing up.' },
    priority: 5,
  },
  {
    type: 'send_email',
    payload: { to: 'bob@example.com', subject: 'Your receipt', body: 'Order #1042 confirmed.' },
    priority: 3,
    idempotency_key: 'receipt-bob-1042',
  },
  {
    type: 'idempotent_write',
    payload: { key: 'demo', value: 42 },
    priority: 0,
    idempotency_key: 'idempotent-demo-1',
  },
  {
    type: 'send_email',
    payload: { to: 'carol@example.com', subject: 'Scheduled digest' },
    priority: 1,
    scheduled_at: new Date(Date.now() + 10_000), // 10s from now
  },
];

async function seed() {
  for (const job of jobs) {
    const result = await pool.query(
      `INSERT INTO jobs (type, payload, priority, scheduled_at, idempotency_key)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [
        job.type,
        JSON.stringify(job.payload),
        job.priority ?? 0,
        job.scheduled_at ?? new Date(),
        job.idempotency_key ?? null,
      ]
    );

    if (result.rows.length > 0) {
      console.log(`enqueued ${job.type} id=${result.rows[0].id}`);
    } else {
      console.log(`skipped ${job.type} (idempotency_key already exists)`);
    }
  }

  await pool.end();
}

seed().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
