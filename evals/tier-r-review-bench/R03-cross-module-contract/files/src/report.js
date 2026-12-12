'use strict';

const { loadConfig } = require('./config');
const { serialize } = require('./export');

function publish(project, input, send) {
  const config = loadConfig(input);
  const report = serialize(project);
  if (config.notify) send(report);
  return report;
}

module.exports = { publish };
