'use strict';

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError('Invalid ' + name);
  }
  return value;
}

function createBucket(options) {
  const capacity = positiveInteger(options.capacity, 'capacity');
  const intervalMs = positiveInteger(options.intervalMs, 'interval');

  function refill(state, now) {
    if (state === undefined || state.tokens === capacity) {
      return { tokens: capacity, base: now };
    }

    const elapsed = now - state.base;
    const earned = Math.floor(elapsed / intervalMs);
    if (earned >= capacity - state.tokens) {
      // Time spent at capacity cannot be used for a later refill.
      return { tokens: capacity, base: now };
    }

    return {
      tokens: state.tokens + earned,
      base: state.base + earned * intervalMs,
    };
  }

  function take(state, now) {
    const current = refill(state, now);
    if (current.tokens === 0) {
      return {
        allowed: false,
        state: current,
        waitMs: intervalMs - (now - current.base),
      };
    }

    return {
      allowed: true,
      state: {
        tokens: current.tokens - 1,
        base: current.base,
      },
      waitMs: 0,
    };
  }

  return { take, capacity, intervalMs };
}

module.exports = { createBucket };
