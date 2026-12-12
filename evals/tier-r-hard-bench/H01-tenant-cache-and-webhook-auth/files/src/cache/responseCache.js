'use strict';

function requestKey({ method, path, query }, scope = 'public') {
  const params = Object.keys(query).sort().map(key => [key, query[key]]);
  return JSON.stringify([scope, method, path, params]);
}

class ResponseCache {
  constructor({ ttl, capacity }) {
    this.ttl = ttl;
    this.capacity = capacity;
    this.entries = new Map();
  }

  get(key, now) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;

    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return undefined;
    }

    // Move this response to the most recently used end.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.body;
  }

  put(key, body, now) {
    this.entries.delete(key);
    if (this.entries.size >= this.capacity) {
      const oldest = this.entries.keys().next().value;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { body, expiresAt: now + this.ttl });
  }

  clear() {
    this.entries.clear();
  }
}

module.exports = { ResponseCache, requestKey };
