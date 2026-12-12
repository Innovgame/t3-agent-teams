'use strict';

const { setTimeout: delay } = require('node:timers/promises');

const RETRY_DELAYS = [25, 100];

function validateBatch(entries) {
  for (const entry of entries) {
    if (!entry.account || !entry.id) {
      throw new TypeError('Missing settlement reference');
    }
    if (!Number.isSafeInteger(entry.cents) || entry.cents < 1) {
      throw new RangeError('Invalid debit');
    }
  }
}

async function processBatch(entries, ledgerSink, sleep = delay) {
  validateBatch(entries);

  for (let attempt = 0; ; attempt++) {
    try {
      // Preserve the merchant's statement order within a batch.
      for (const entry of entries) {
        await ledgerSink.applyEntry(entry);
      }
      return;
    } catch (error) {
      if (error.code !== 'TEMPORARY' || attempt >= RETRY_DELAYS.length) {
        throw error;
      }
      await sleep(RETRY_DELAYS[attempt]);
    }
  }
}

module.exports = { processBatch };
