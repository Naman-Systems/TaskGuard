async function failingJob(job) {
  const { reason } = job.payload;
  throw new Error(reason || 'deliberate failure for retry demo');
}

module.exports = failingJob;
