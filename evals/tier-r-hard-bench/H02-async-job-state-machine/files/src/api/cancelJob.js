'use strict';

function response(status, body) {
  return {
    status,
    headers: { 'cache-control': 'no-store' },
    body,
  };
}

function cancelled(job) {
  return response(200, {
    id: job.id,
    status: job.status,
    revision: job.revision,
  });
}

function cancelJob({ jobId, merchant }, jobStore) {
  const job = jobStore.get(jobId);
  if (!job || job.merchant !== merchant) {
    return response(404, { code: 'unknown_job' });
  }

  if (job.status === 'cancelled') return cancelled(job);
  if (!jobStore.cancel(jobId)) {
    return response(409, {
      code: 'already_finished',
      status: job.status,
    });
  }

  return cancelled(jobStore.get(jobId));
}

module.exports = { cancelJob };
