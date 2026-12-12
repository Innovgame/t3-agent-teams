'use strict';

class CheckpointStore {
  #history = new Map();

  // Each row represents one acknowledged batch, in submission order.
  append(jobId, start, entries) {
    const history = this.#history.get(jobId) ?? [];
    const previous = history.at(-1);
    if (start !== (previous?.offset ?? 0)) {
      throw new Error('Out-of-order settlement');
    }

    const row = {
      batch: history.length + 1,
      offset: start + entries.length,
      lastEntry: entries.at(-1).id,
      cents: entries.reduce((sum, item) => sum + item.cents, 0),
    };

    history.push(Object.freeze(row));
    this.#history.set(jobId, history);
  }

  progress(jobId) {
    const rows = this.#history.get(jobId) ?? [];
    return {
      batches: rows.length,
      processed: rows.at(-1)?.offset ?? 0,
      totalCents: rows.reduce((sum, row) => sum + row.cents, 0),
    };
  }

  history(jobId) {
    return [...(this.#history.get(jobId) ?? [])];
  }
}

module.exports = { CheckpointStore };
