'use strict';

const { tenantContext } = require('./middleware/tenantContext');
const { ResponseCache } = require('./cache/responseCache');
const { exportOrders } = require('./routes/exports');
const { ReplayStore } = require('./webhooks/replayStore');
const { createHandler } = require('./webhooks/handler');
const verifier = require('./webhooks/verifier');

function createApp({ sessions, orders, secret, deliver, clock = Date.now }) {
  const cache = new ResponseCache({ ttl: 30_000, capacity: 500 });
  const replayStore = new ReplayStore();
  const receive = createHandler({ secret, verifier, replayStore, deliver });

  function dispatch(req) {
    const now = clock();
    if (req.path === '/webhooks/settled') {
      if (req.method !== 'POST') return { status: 405 };
      return receive(req, now);
    }

    if (req.path !== '/exports') return { status: 404 };
    if (req.method !== 'GET') return { status: 405 };

    const context = tenantContext(req, sessions, now);
    if (!context) return { status: 401 };
    if (!context.canExport) return { status: 403 };

    return exportOrders(context, { orders, cache, now });
  }

  return { dispatch };
}

module.exports = { createApp };
