import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';

export function gateEnvironment() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|PREFIX|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE)$/i.test(key)) {
      delete env[key];
    }
  }
  return env;
}

export function run(exe, args) {
  const output = execFileSync(exe, args, {
    env: gateEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  return new TextDecoder('utf-8', { fatal: true }).decode(output);
}

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function snapshot(cli, { requireInstance = true, keepReview = false } = {}) {
  if (!isAbsolute(cli)) throw new Error('Absolute CLI path required');
  const raw = run(cli, ['snapshot', '--review']);
  const review = JSON.parse(raw);
  const { version, instance, snapshot, files, checksum } = review;
  if (version !== 2 || !hash(snapshot?.id) || (requireInstance && !hash(instance))) {
    throw new Error('Invalid review snapshot');
  }
  // Rust's v2 reader denies unknown fields on both structs.
  if (keepReview && (Object.keys(review).length !== 5 || Object.keys(snapshot).length !== 3
      || !hash(instance) || !hash(checksum) || !files || typeof files !== 'object' || Array.isArray(files)
      || !(snapshot.branch === null || typeof snapshot.branch === 'string')
      || Object.values(files).some(value => value !== 'staged-deletion' && !hash(value)))) {
    throw new Error('Incomplete review snapshot');
  }
  return { instance, id: snapshot.id, head: snapshot.head, raw: keepReview ? raw : undefined };
}

// Stable across JSON key reordering. This identifies an attempt, not a signature.
export function receiptId(r) {
  return digest([r.version, r.attempt, r.name, r.commandHash, r.instance, r.before, r.after,
    r.durationMs, r.outcome, r.exitCode]);
}

export function checkReceipt(r, current) {
  if (!current || r?.version !== 1 || typeof r.name !== 'string' || !r.name.trim()
      || !hash(r.commandHash) || !hash(r.attempt) || r.id !== receiptId(r)
      || !Number.isSafeInteger(r.durationMs) || r.durationMs < 0
      || r.instance !== current.instance || r.before !== current.id || r.after !== current.id
      || !(r.outcome === 'exited' ? Number.isSafeInteger(r.exitCode)
        : ['timeout', 'interrupted', 'launch-error'].includes(r.outcome) && r.exitCode === null)) {
    throw new Error('Invalid or stale gate receipt');
  }
}
