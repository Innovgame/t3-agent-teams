'use strict';

const { createClock } = require('../util/clock');
const { createBucket } = require('../limiter/tokenBucket');
const { SingleFlight } = require('../limiter/singleFlight');
const { tooManyRequests } = require('../errors/httpError');

function validateStore(store) {
  if (typeof store?.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('Expected a quota store');
  }
}

function customerKey(request) {
  const key = request?.customerId;
  if (typeof key !== 'string' || !key.length) {
    throw new TypeError('Customer identity required');
  }
  return key;
}

function createRateLimit({ store, capacity, intervalMs, clock }) {
  validateStore(store);
  const now = createClock(clock);
  const bucket = createBucket({ capacity, intervalMs });
  const queue = new SingleFlight();

  async function settle(key) {
    const stored = await store.get(key);
    const decision = bucket.take(stored, now());

    if (!decision.allowed) {
      throw tooManyRequests(decision.waitMs);
    }

    await store.set(key, decision.state);
    const remaining = decision.state.tokens;
    const remainingTokens = remaining;
    return {
      remaining: remainingTokens,
      capacity: bucket.capacity,
    };
  }

  async function check(request) {
    const key = customerKey(request);
    return queue.run(key, () => settle(key));
  }

  return {
    check,
    pendingKeys: () => queue.size,
    drain: () => queue.drain(),
  };
}

module.exports = { createRateLimit };
