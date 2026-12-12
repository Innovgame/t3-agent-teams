'use strict';

class SingleFlight {
  #tails = new Map();

  get size() {
    return this.#tails.size;
  }

  pending(key) {
    return this.#tails.has(key);
  }

  run(key, operation) {
    if (typeof operation !== 'function') {
      throw new TypeError('Expected a queued operation');
    }

    const previous = this.#tails.get(key) ?? Promise.resolve();
    const start = () => operation();

    // A rejected write belongs to its caller. The next read still runs.
    const tail = previous.then(start, start).finally(() => {
      if (this.#tails.get(key) === tail) {
        this.#tails.delete(key);
      }
    });

    this.#tails.set(key, tail);
    return tail;
  }

  // Diagnostics can wait for the requests already queued at sampling time.
  async drain() {
    const snapshot = [...this.#tails.values()];
    await Promise.allSettled(snapshot);
  }
}

module.exports = { SingleFlight };
