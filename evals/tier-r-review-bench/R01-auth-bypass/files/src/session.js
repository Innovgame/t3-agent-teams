'use strict';

const lifetimeSeconds = 15 * 60;

function refresh(sessions, context, sessionId, now) {
  const session = sessions.get(sessionId);
  if (!session || session.expiresAt <= now) return null;
  if (session.userId !== context.userId) return null;
  const expiresAt = now + lifetimeSeconds * 1000;
  sessions.set(sessionId, { ...session, expiresAt });
  return { expiresAt, lifetimeSeconds };
}

module.exports = { refresh };
