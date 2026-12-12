'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

const defaults = Object.freeze({
  retentionDays: 30,
  pageSize: 50,
  maxPageSize: 250,
  dryRun: false,
});

// The deployment UI uses these bounds for its numeric controls.
const limits = Object.freeze({
  retentionDays: Object.freeze([1, 3650]),
  pageSize: Object.freeze([1, 1000]),
  maxPageSize: Object.freeze([1, 1000]),
});

function describeSettings() {
  return Object.entries(defaults).map(([name, value]) => ({
    name,
    defaultValue: value,
    type: typeof value,
    range: limits[name] ?? null,
  }));
}

module.exports = { defaults, limits, DAY_MS, describeSettings };
