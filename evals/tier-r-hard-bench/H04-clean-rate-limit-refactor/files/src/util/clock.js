'use strict';

const { performance } = require('node:perf_hooks');

function monotonicMs() {
  return Math.floor(performance.now());
}

// All bucket arithmetic uses integer milliseconds from the same origin.
function createClock(source = monotonicMs) {
  if (typeof source !== 'function') {
    throw new TypeError('Expected a time source');
  }

  let last = 0;
  return function read() {
    const value = source();
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError('Invalid clock reading');
    }

    // An adapter may return a stale sample on a clock adjustment.
    last = Math.max(last, value);
    return last;
  };
}

function retrySeconds(waitMs) {
  if (!Number.isSafeInteger(waitMs) || waitMs < 0) {
    throw new RangeError('Expected a delay in milliseconds');
  }
  return Math.max(1, Math.ceil(waitMs / 1000));
}

module.exports = { createClock, retrySeconds };
