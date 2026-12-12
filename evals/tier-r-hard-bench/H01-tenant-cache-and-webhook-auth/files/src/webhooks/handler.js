'use strict';

function parseSettlement(rawBody) {
  let data;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (data?.type !== 'settled') return null;
  if (typeof data.orderId !== 'string' || !data.orderId) return null;
  if (typeof data.tenantId !== 'string' || !data.tenantId) return null;

  return {
    orderId: data.orderId,
    tenantId: data.tenantId,
  };
}

function createHandler({ secret, verifier, replayStore, deliver }) {
  return function receive(req, now) {
    const envelope = verifier.parseEnvelope(req.headers, now);
    if (!envelope || typeof req.rawBody !== 'string') return { status: 400 };

    const settlement = parseSettlement(req.rawBody);
    if (!settlement) return { status: 400 };

    const { eventId } = envelope;
    if (!replayStore.markSeen(eventId, now)) {
      return { status: 409, code: 'duplicate' };
    }
    if (!verifier.verifySignature(secret, envelope, req.rawBody)) {
      return { status: 401, code: 'invalid_signature' };
    }

    deliver({ eventId, ...settlement });
    return { status: 202 };
  };
}

module.exports = { createHandler };
