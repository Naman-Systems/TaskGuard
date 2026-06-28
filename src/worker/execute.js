const sendEmail = require('../handlers/send_email');
const idempotentWrite = require('../handlers/idempotent_write');

const handlers = {
  send_email: sendEmail,
  idempotent_write: idempotentWrite,
};

async function execute(job) {
  const handler = handlers[job.type];
  if (!handler) {
    throw new Error(`no handler registered for job type: ${job.type}`);
  }
  await handler(job);
}

module.exports = { execute };
