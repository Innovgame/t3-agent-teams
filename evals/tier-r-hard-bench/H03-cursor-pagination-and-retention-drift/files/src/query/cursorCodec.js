'use strict';

const VERSION = 2;

class CursorError extends Error {
  constructor() {
    super('Invalid audit cursor');
    this.code = 'INVALID_CURSOR';
  }
}

function encode(row) {
  const fields = [VERSION, row.createdAt];
  return Buffer.from(JSON.stringify(fields)).toString('base64url');
}

function decode(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new CursorError();
  }

  let fields;
  try {
    fields = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw new CursorError();
  }

  if (!Array.isArray(fields) || fields.length !== 2) throw new CursorError();
  const [version, createdAt] = fields;
  if (version !== VERSION || !Number.isSafeInteger(createdAt)) {
    throw new CursorError();
  }
  return { createdAt };
}

module.exports = { encode, decode, CursorError };
