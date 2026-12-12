'use strict';

function compareEvents(left, right) {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

class AuditRepo {
  #events = new Map();

  constructor(events = []) {
    for (const event of events) this.append(event);
  }

  append(event) {
    if (this.#events.has(event.id)) throw new Error('Duplicate audit event');
    this.#events.set(event.id, Object.freeze({ ...event }));
  }

  list(workspace, cursor, limit) {
    const rows = [];
    for (const row of this.#events.values()) {
      if (row.workspace !== workspace) continue;
      if (!cursor || row.createdAt > cursor.createdAt) {
        rows.push(row);
      }
    }

    rows.sort(compareEvents);
    return rows.slice(0, limit);
  }

  countBefore(cutoff) {
    let count = 0;
    for (const event of this.#events.values()) {
      if (event.createdAt < cutoff) count++;
    }
    return count;
  }

  deleteBefore(cutoff) {
    let removed = 0;
    for (const [id, event] of this.#events) {
      if (event.createdAt < cutoff) {
        this.#events.delete(id);
        removed++;
      }
    }
    return removed;
  }

  get size() {
    return this.#events.size;
  }
}

module.exports = { AuditRepo };
