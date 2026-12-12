'use strict';

function snapshot(job) {
  return {
    id: job.id,
    merchant: job.merchant,
    status: job.status,
    revision: job.revision,
    result: job.result,
    error: job.error,
  };
}

class JobStore {
  #jobs = new Map();

  submit(id, merchant, entries) {
    if (this.#jobs.has(id)) throw new Error('Duplicate job');

    const job = {
      id,
      merchant,
      entries: Object.freeze(entries.map(entry => Object.freeze({ ...entry }))),
      status: 'queued',
      revision: 0,
      result: null,
      error: null,
    };
    this.#jobs.set(id, job);
    return snapshot(job);
  }

  get(id) {
    const job = this.#jobs.get(id);
    return job ? snapshot(job) : null;
  }

  claim(id) {
    const job = this.#jobs.get(id);
    if (job?.status !== 'queued') return null;
    job.status = 'running';
    job.revision++;
    return { revision: job.revision, entries: job.entries };
  }

  cancel(id) {
    const job = this.#jobs.get(id);
    if (!job || !['queued', 'running'].includes(job.status)) return false;
    job.status = 'cancelled';
    job.revision++;
    return true;
  }

  markCompleted(id, result) {
    const job = this.#jobs.get(id);
    job.status = 'completed';
    job.result = Object.freeze({ ...result });
    job.revision++;
  }

  markFailed(id, revision, error) {
    const job = this.#jobs.get(id);
    if (job?.status !== 'running' || job.revision !== revision) return;
    job.status = 'failed';
    job.error = error.message;
    job.revision++;
  }
}

module.exports = { JobStore };
