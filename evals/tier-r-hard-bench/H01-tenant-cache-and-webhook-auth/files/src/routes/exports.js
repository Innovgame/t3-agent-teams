'use strict';

const { requestKey } = require('../cache/responseCache');

const statuses = new Set(['pending', 'settled', 'refunded']);

function validFilters(query) {
  for (const [key, value] of Object.entries(query)) {
    if (typeof value !== 'string') return false;
    if (key === 'status' && statuses.has(value)) continue;
    if (key === 'currency' && /^[A-Z]{3}$/.test(value)) continue;
    return false;
  }
  return true;
}

function buildReport(req, orders) {
  const rows = [];
  for (const order of orders) {
    if (order.tenantId !== req.tenantId) continue;
    if (req.query.status && order.status !== req.query.status) continue;
    if (req.query.currency && order.currency !== req.query.currency) continue;
    rows.push({
      reference: order.id,
      email: order.customerEmail,
      total: order.totalCents,
      currency: order.currency,
      status: order.status,
    });
  }
  return JSON.stringify({ count: rows.length, rows });
}

function exportOrders(req, { orders, cache, now }) {
  if (!validFilters(req.query)) return { status: 400 };

  const key = requestKey(req);
  let body = cache.get(key, now);
  if (body === undefined) {
    body = buildReport(req, orders);
    cache.put(key, body, now);
  }

  return {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'private, no-store',
    },
    body,
  };
}

module.exports = { exportOrders };
