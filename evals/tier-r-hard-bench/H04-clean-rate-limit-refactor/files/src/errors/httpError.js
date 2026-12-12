'use strict';

const { retrySeconds } = require('../util/clock');

class HttpError extends Error {
  constructor(status, body, headers = {}) {
    super(body.error);
    this.name = 'HttpError';
    this.status = status;
    this.body = Object.freeze({ ...body });
    this.headers = Object.freeze({
      'Content-Type': 'application/json',
      ...headers,
    });
  }

  toJSON() {
    return this.body;
  }

  send(response) {
    response.writeHead(this.status, this.headers);
    response.end(JSON.stringify(this));
  }
}

function tooManyRequests(waitMs) {
  const retryAfter = retrySeconds(waitMs);
  const body = {
    error: 'rate_limited',
    retryAfter,
  };

  return new HttpError(429, body, {
    'Retry-After': String(retryAfter),
    'Cache-Control': 'no-store',
  });
}

module.exports = { HttpError, tooManyRequests };
