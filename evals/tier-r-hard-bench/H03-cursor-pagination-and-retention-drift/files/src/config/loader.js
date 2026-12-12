'use strict';

const { defaults, limits } = require('./defaults');

function integer(name, value) {
  const [min, max] = limits[name];
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError('Out of range: ' + name);
  }
  return value;
}

function loadConfig(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Expected a settings object');
  }

  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(defaults, key)) {
      throw new TypeError('Unknown setting: ' + key);
    }
  }

  const values = { ...defaults, ...input };
  if (typeof values.dryRun !== 'boolean') {
    throw new TypeError('Expected a boolean dryRun');
  }

  const pageSize = integer('pageSize', values.pageSize);
  const maxPageSize = integer('maxPageSize', values.maxPageSize);
  return Object.freeze({
    retentionDays: integer('retentionDays', values.retentionDays),
    pageSize: Math.min(pageSize, maxPageSize),
    maxPageSize,
    dryRun: values.dryRun,
  });
}

module.exports = { loadConfig };
