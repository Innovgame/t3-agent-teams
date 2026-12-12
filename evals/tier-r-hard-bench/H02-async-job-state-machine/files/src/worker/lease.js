'use strict';

class LeaseLost extends Error {
  constructor(jobId) {
    super('Job is no longer active: ' + jobId);
    this.name = 'LeaseLost';
  }
}

function acquire(jobStore, jobId) {
  const claim = jobStore.claim(jobId);
  if (!claim) return null;

  const token = claim.revision;
  const active = () => {
    const current = jobStore.get(jobId);
    return current?.status === 'running' && current.revision === token;
  };

  return {
    token,
    entries: claim.entries,
    active,
    assertActive() {
      if (!active()) throw new LeaseLost(jobId);
    },
  };
}

module.exports = { acquire, LeaseLost };
