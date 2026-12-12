'use strict';

const { loadConfig } = require('./config/loader');
const { describeSettings } = require('./config/defaults');
const { AuditRepo } = require('./repo/auditRepo');
const { createFeed } = require('./service/auditFeed');
const { purgeExpired } = require('./jobs/purgeExpired');

function createService({ events, settings, clock = Date.now }) {
  const config = loadConfig(settings);
  const repo = new AuditRepo(events);
  const readPage = createFeed(repo, config);

  let lastMaintenance = null;
  function maintain() {
    const startedAt = clock();
    const report = purgeExpired(repo, config, startedAt);
    lastMaintenance = Object.freeze({ startedAt, ...report });
    return lastMaintenance;
  }

  function status() {
    return {
      records: repo.size,
      lastMaintenance,
      maxPageSize: config.maxPageSize,
    };
  }

  return {
    readPage,
    maintain,
    status,
    ingest: event => repo.append(event),
  };
}

module.exports = { createService, describeSettings };
