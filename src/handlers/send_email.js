async function sendEmail(job) {
  const { to, subject, body } = job.payload;

  if (!to || !subject) {
    throw new Error('send_email: missing required fields to or subject');
  }

  // In production this calls SendGrid / SES / SMTP
  // body is intentionally omitted from logs to avoid storing PII in plaintext
  console.log(`[send_email] to=${to} subject="${subject}"`);

  // Simulate async I/O (e.g. SMTP round-trip)
  await new Promise((resolve) => setTimeout(resolve, 80));

  console.log(`[send_email] delivered to=${to}`);
}

module.exports = sendEmail;
