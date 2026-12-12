'use strict';

const codec = require('../query/cursorCodec');

function resolveLimit(requested, config) {
  if (requested === undefined) return config.pageSize;
  if (!Number.isSafeInteger(requested) || requested < 1) {
    throw new RangeError('Invalid page size');
  }
  return Math.min(requested, config.maxPageSize);
}

function publicEvent(row) {
  return {
    id: row.id,
    createdAt: row.createdAt,
    type: row.type,
  };
}

function createFeed(repo, config) {
  return function readPage({ workspace, after = null, limit }) {
    if (typeof workspace !== 'string' || !workspace) {
      throw new TypeError('Workspace required');
    }

    const size = resolveLimit(limit, config);
    const cursor = after === null ? null : codec.decode(after);

    // Fetch one extra row to avoid an empty round trip at the end.
    const rows = repo.list(workspace, cursor, size + 1);
    const items = rows.slice(0, size);
    const next = rows.length > size ? codec.encode(items.at(-1)) : null;

    return {
      items: items.map(publicEvent),
      next,
    };
  };
}

module.exports = { createFeed };
