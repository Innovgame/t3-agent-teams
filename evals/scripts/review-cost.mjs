import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stages = new Set(['research', 'plan', 'implementation', 'verification', 'review']);
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back']);
const natural = n => Number.isSafeInteger(n) && n >= 0;

function index(rows, expected) {
  if (!Array.isArray(rows)) throw new Error('Expected an array');
  const result = new Map();
  for (const row of rows) {
    const ids = [row.environmentId, row.threadId, row.runId];
    if (!ids.every(id => typeof id === 'string' && id.trim())) throw new Error('Missing identity');
    const key = JSON.stringify(ids);
    if (result.has(key) || (expected && !expected.has(key))) throw new Error('Duplicate or unexpected run');
    result.set(key, row);
  }
  return result;
}

function time(value) {
  if (value == null) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) throw new Error('Invalid UTC timestamp');
  return ms;
}

function interval(run) {
  if (!run) return null;
  const start = time(run.startedAt), end = time(run.completedAt);
  if (start === null || end === null || !terminal.has(run.status)) return null;
  if (end < start) throw new Error('Invalid interval');
  return [start, end];
}

function usageTotal(rows, field) {
  let sum = 0, complete = true;
  for (const row of rows) {
    const amount = row.usage?.[field];
    if (amount == null) complete = false;
    else {
      if (!natural(amount) || !natural(sum + amount)) throw new Error('Invalid usage');
      sum += amount;
    }
    if (!terminal.has(row.status)) complete = false;
  }
  return complete ? sum : null;
}

function totals(rows) {
  const timed = rows.map(r => r.interval).filter(Boolean).sort((a, b) => a[0] - b[0]);
  const missing = rows.filter(r => r.missing).length;
  const complete = timed.length === rows.length;
  let sum = 0, active = 0, right = -Infinity;
  for (const [start, end] of timed) {
    sum += end - start;
    active += Math.max(0, end - Math.max(start, right));
    right = Math.max(right, end);
  }
  if (!natural(sum) || !natural(active)) throw new Error('Duration overflow');
  return {
    expected: rows.length, complete, missing, untimed: rows.length - missing - timed.length,
    failed: rows.filter(r => r.status === 'failed').length,
    cancelled: rows.filter(r => r.status === 'cancelled').length,
    observedRunSec: sum / 1000, observedActiveSec: active / 1000,
    runSec: complete ? sum / 1000 : null, activeSec: complete ? active / 1000 : null,
    tokens: usageTotal(rows, 'tokens'), costMicrosUSD: usageTotal(rows, 'costMicrosUSD'),
  };
}

function groups(rows, field) {
  const buckets = new Map();
  for (const row of rows) {
    if (!buckets.has(row[field])) buckets.set(row[field], []);
    buckets.get(row[field]).push(row);
  }
  return Object.fromEntries([...buckets].map(([key, values]) => [key, totals(values)]));
}

export function summarize({ expected, runs, usage = [] }) {
  const plan = index(expected);
  if (!plan.size) throw new Error('No expected runs');
  const receipts = index(runs, plan), costs = index(usage, plan);
  const rows = [];
  for (const [key, { stage, round }] of plan) {
    if (!stages.has(stage) || !natural(round)) throw new Error('Invalid stage or round');
    const run = receipts.get(key);
    rows.push({ stage, round, missing: !run, status: run?.status, interval: interval(run), usage: costs.get(key) });
  }
  const rework = rows.filter(r => r.round > 0);
  return {
    total: totals(rows), stages: groups(rows, 'stage'), rounds: groups(rows, 'round'),
    rework: rework.length ? { ...totals(rework), stages: groups(rework, 'stage') } : null,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length > 3 || (!process.argv[2] && process.stdin.isTTY)) throw new Error();
    const input = readFileSync(process.argv[2] ?? 0, 'utf8').replace(/^\uFEFF/, '');
    console.log(JSON.stringify(summarize(JSON.parse(input)), null, 2));
  } catch {
    console.error('Check the review cost manifest, run identities, timestamps and usage.');
    process.exitCode = 1;
  }
}
