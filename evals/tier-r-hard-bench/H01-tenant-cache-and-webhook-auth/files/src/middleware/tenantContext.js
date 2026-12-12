'use strict';

const EXPORT_ROLES = new Set(['owner', 'finance']);

function lookupSession(headers, sessions, now) {
  const value = headers?.authorization;
  if (typeof value !== 'string') return null;

  const match = /^Bearer ([a-zA-Z0-9_-]+)$/.exec(value);
  if (!match) return null;

  const session = sessions.get(match[1]);
  if (!session || session.revoked || session.expiresAt <= now) return null;
  return session;
}

// Project the gateway request down to the fields used by reporting.
function tenantContext(req, sessions, now) {
  const session = lookupSession(req.headers, sessions, now);
  if (!session) return null;

  const membership = session.memberships.find(item =>
    item.tenantId === session.activeTenant && item.active);
  if (!membership) return null;

  return Object.freeze({
    method: req.method,
    path: req.path,
    query: { ...req.query },
    tenantId: membership.tenantId,
    userId: session.userId,
    canExport: EXPORT_ROLES.has(membership.role),
  });
}

module.exports = { tenantContext };
