'use strict';

// Keep the first receipt time for settlement support inquiries.
class ReplayStore {
  #receipts = new Map();

  markSeen(eventId, now) {
    if (this.#receipts.has(eventId)) {
      return false;
    }

    this.#receipts.set(eventId, now);
    return true;
  }

  receivedAt(eventId) {
    return this.#receipts.get(eventId) ?? null;
  }

  // Operations can export a bounded sample for a reconciliation window.
  sampleSince(start, limit = 100) {
    const sample = [];
    for (const [eventId, receivedAt] of this.#receipts) {
      if (sample.length >= limit) break;
      if (receivedAt >= start) {
        sample.push({ eventId, receivedAt });
      }
    }
    return sample;
  }
}

module.exports = { ReplayStore };
