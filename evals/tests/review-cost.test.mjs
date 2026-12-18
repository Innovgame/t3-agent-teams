import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { summarize } from '../scripts/review-cost.mjs';

const key = runId => ({ environmentId: 'local', threadId: 'private-thread', runId });
const expected = (id, stage, round) => ({ ...key(id), stage, round });
const at = sec => new Date(1700000000000 + sec * 1000).toISOString();
const run = (id, start, end, status = 'completed') =>
  ({ ...key(id), status, startedAt: at(start), completedAt: at(end) });

test('sums attempts, merges nested and cross-stage intervals, and keeps retries separate from rework', () => {
  const result = summarize({
    expected: [expected('a', 'review', 0), expected('b', 'review', 0), expected('c', 'implementation', 1),
      expected('d', 'implementation', 1), expected('e', 'review', 1)],
    runs: [run('e', 18, 22), run('b', 2, 4), run('a', 0, 10), run('d', 12, 14),
      run('c', 9, 11, 'failed')],
  });
  assert.equal(result.total.runSec, 20);
  assert.equal(result.total.activeSec, 17);
  assert.equal(result.total.complete, true);
  assert.equal(result.stages.review.activeSec, 14);
  assert.equal(result.rounds[0].activeSec, 10);
  assert.equal(result.rounds[1].runSec, 8);
  assert.equal(result.rework.failed, 1);
  assert.equal(result.rework.activeSec, 8);
  assert.equal(result.rework.stages.review.runSec, 4);
  assert.equal(result.total.tokens, null);
  assert.equal(result.total.costMicrosUSD, null);
  assert.doesNotMatch(JSON.stringify(result), /private-thread/);
});

test('missing receipts, missing times and in-flight runs do not silently lower totals', () => {
  const result = summarize({
    expected: ['a', 'b', 'c', 'd'].map(id => expected(id, 'verification', 0)),
    runs: [run('a', 1, 2, 'cancelled'), { ...run('b', 3, 4), startedAt: null },
      { ...run('c', 4, 5, 'running'), completedAt: null }],
  });
  assert.equal(result.total.missing, 1);
  assert.equal(result.total.untimed, 2);
  assert.equal(result.total.cancelled, 1);
  assert.equal(result.total.complete, false);
  assert.equal(result.total.runSec, null);
  assert.equal(result.total.activeSec, null);
  assert.equal(result.total.observedActiveSec, 1);
  assert.equal(result.total.observedRunSec, 1);
  assert.equal(result.rework, null);
});

test('matches all identity fields and aggregates only independently supplied complete usage', () => {
  const manifest = {
    expected: [expected('r', 'review', 0), { ...expected('r', 'review', 1), environmentId: 'remote' }],
    runs: [run('r', 1, 3), { ...run('r', 4, 6), environmentId: 'remote' }],
    usage: [{ ...key('r'), tokens: 10, costMicrosUSD: 0 }],
  };
  const first = summarize(manifest);
  assert.equal(first.rounds[0].costMicrosUSD, 0);
  assert.equal(first.total.tokens, null);
  manifest.usage.push({ ...key('r'), environmentId: 'remote', tokens: 30 });
  const result = summarize(manifest);
  assert.equal(result.total.tokens, 40);
  assert.equal(result.total.costMicrosUSD, null);
  assert.equal(result.rework.tokens, 30);
});

test('rejects ambiguous inputs and keeps parse errors private', () => {
  const a = expected('private', 'review', 0);
  const b = run('private', 1, 3);
  const input = { expected: [a], runs: [b] };
  for (const patch of [
    { expected: [] }, { expected: [a, a] }, { runs: [b, b] }, { runs: [run('private', 2, 1)] },
    { expected: [{ ...a, stage: '__proto__' }] }, { expected: [{ ...a, round: -1 }] },
    { runs: [{ ...b, threadId: 'other' }] }, { usage: [{ ...a, tokens: -1 }] },
    { usage: [a, a] }, { runs: [{ ...b, startedAt: 'not UTC' }] },
  ]) assert.throws(() => summarize({ ...input, ...patch }));
  const cli = fileURLToPath(new URL('../scripts/review-cost.mjs', import.meta.url));
  const invoke = input => spawnSync(process.execPath, [cli], { input, encoding: 'utf8', timeout: 5000 });
  const bad = invoke('{"private":"invalid"');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.doesNotMatch(bad.stderr, /private/);
  const good = invoke(JSON.stringify(input));
  assert.equal(good.status, 0);
  assert.deepEqual(JSON.parse(good.stdout), summarize(input));
});
