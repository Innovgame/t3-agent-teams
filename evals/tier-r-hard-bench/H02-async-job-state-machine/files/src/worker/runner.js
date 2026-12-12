'use strict';

const { acquire, LeaseLost } = require('./lease');
const { processBatch } = require('../pipeline/batchProcessor');

function createRunner({ jobStore, checkpoints, ledgerSink, batchSize = 50, sleep }) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError('Invalid settlement batch size');
  }

  async function settle(jobId, lease) {
    const { entries } = lease;
    for (let start = 0; start < entries.length; start += batchSize) {
      lease.assertActive();
      const batch = entries.slice(start, start + batchSize);
      await processBatch(batch, ledgerSink, sleep);
      checkpoints.append(jobId, start, batch);
    }

    return checkpoints.progress(jobId);
  }

  return async function run(jobId) {
    const lease = acquire(jobStore, jobId);
    if (!lease) return jobStore.get(jobId);

    try {
      const result = await settle(jobId, lease);
      jobStore.markCompleted(jobId, result);
    } catch (error) {
      if (!(error instanceof LeaseLost)) {
        jobStore.markFailed(jobId, lease.token, error);
      }
    }

    return jobStore.get(jobId);
  };
}

module.exports = { createRunner };
