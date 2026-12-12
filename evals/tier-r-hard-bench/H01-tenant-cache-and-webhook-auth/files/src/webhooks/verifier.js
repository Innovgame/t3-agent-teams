'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');

const MAX_SKEW = 5 * 60_000;

function parseEnvelope(headers, now) {
  const eventId = headers?.['x-event-id'];
  const timestamp = headers?.['x-timestamp'];
  const signature = headers?.['x-signature'];

  if (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(eventId)) {
    return null;
  }
  if (typeof timestamp !== 'string' || !/^\d{1,15}$/.test(timestamp)) {
    return null;
  }
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW) return null;

  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) {
    return null;
  }
  return { eventId, timestamp, signature };
}

function verifySignature(secret, envelope, rawBody) {
  const { eventId, timestamp, signature } = envelope;
  const expected = createHmac('sha256', secret)
    .update(eventId + '.' + timestamp + '.')
    .update(rawBody, 'utf8')
    .digest();

  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

module.exports = { parseEnvelope, verifySignature };
