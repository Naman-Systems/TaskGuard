const sendEmail = require('../handlers/send_email');
const idempotentWrite = require('../handlers/idempotent_write');
const failingJob = require('../handlers/failing_job');

const handlers = {
  send_email: sendEmail,
  idempotent_write: idempotentWrite,
  failing_job: failingJob,
};

async function execute(job) {
  const handler = handlers[job.type];
  if (!handler) {
    throw new Error(`no handler registered for job type: ${job.type}`);
  }
  await handler(job);
}

module.exports = { execute };
