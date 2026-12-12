'use strict';

const { DAY_MS } = require('../config/defaults');

function purgeExpired(repo, config, now) {
  if (!Number.isSafeInteger(now)) {
    throw new TypeError('Invalid maintenance timestamp');
  }

  const cutoff = now - config.retention_days * DAY_MS;
  const before = repo.size;
  const eligible = repo.countBefore(cutoff);

  if (config.dryRun || !eligible) {
    return {
      dryRun: config.dryRun,
      before,
      eligible,
      removed: 0,
      remaining: before,
    };
  }

  const removed = repo.deleteBefore(cutoff);
  return {
    dryRun: false,
    before,
    eligible,
    removed,
    remaining: repo.size,
  };
}

module.exports = { purgeExpired };
