'use strict';

// TODO: retire the text access log when all consumers accept JSON.
function formatLimit(limit) {
  var parts = [];
  parts.push('remaining=' + limit.remaining);
  parts.push('capacity=' + limit.capacity);
  return parts.join(' ');
}

function quoteField(text) {
  return JSON.stringify(String(text));
}

function formatAccess(requestId, decision) {
  var prefix = 'request=' + quoteField(requestId);
  if (decision.status === 429) {
    return [
      prefix,
      'status=429',
      'retry=' + decision.headers['Retry-After'],
    ].join(' ');
  }
  return prefix + ' status=allowed ' + formatLimit(decision);
}

function formatPolicy(policy) {
  var fields = [
    'capacity=' + policy.capacity,
    'interval=' + policy.intervalMs + 'ms',
  ];
  return fields.join(' ');
}

module.exports = { formatAccess, formatPolicy };
