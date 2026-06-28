require('dotenv').config();
const pool = require('../src/db');

async function main() {
  const { rows } = await pool.query(
    `SELECT id, original_id, type, payload, attempts, last_error, failed_at
     FROM dead_letter_jobs
     ORDER BY failed_at DESC
     LIMIT 50`
  );

  if (rows.length === 0) {
    console.log('dead-letter queue is empty');
    await pool.end();
    return;
  }

  console.log(`${rows.length} dead-letter job(s):\n`);
  for (const row of rows) {
    console.log(`id:          ${row.id}`);
    console.log(`original_id: ${row.original_id}`);
    console.log(`type:        ${row.type}`);
    console.log(`attempts:    ${row.attempts}`);
    console.log(`last_error:  ${row.last_error}`);
    console.log(`failed_at:   ${row.failed_at.toISOString()}`);
    console.log(`payload:     ${JSON.stringify(row.payload)}`);
    console.log('---');
  }

  await pool.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
