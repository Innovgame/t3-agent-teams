import { checkReceipt, digest, run, snapshot } from './gate-receipt.mjs';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parseArgs, TextDecoder } from 'node:util';

// The lead supplies only the original acceptance criteria and factual references.
// Never copy a builder's report, arbitrary command output or the whole index.
class BriefError extends Error {}

function requireInput(condition, message) {
  if (!condition) throw new BriefError(message);
}

const text = s => typeof s === 'string' && s.trim() !== '' && !/[\x00-\x1f]/.test(s);
const path = s => text(s) && !/[:\\]/.test(s) && s.split('/').every(p => p && p !== '.' && p !== '..');
const strings = list => Array.isArray(list) && list.every(text) && new Set(list).size === list.length;
const fields = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).every(key => keys.includes(key));
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const json = file => JSON.parse(decode(readFileSync(file)));

function evidence(input, receipts) {
  requireInput(fields(input, ['acceptance', 'gates', 'scope', 'gaps', 'snapshotId']), 'fields');
  const { acceptance, gaps = [], scope } = input;
  requireInput(Array.isArray(acceptance) && acceptance.length && Array.isArray(input.gates) && strings(gaps), 'facts');
  if (scope !== undefined) requireInput(strings(scope) && scope.every(path), 'scope');
  const checks = new Map();
  const gates = input.gates.map(gate => {
    requireInput(text(gate?.name) && !checks.has(gate.name)
      && (gate.evidence === undefined || text(gate.evidence)), 'gate');
    const receipt = receipts.get(gate.name);
    if (!receipt) {
      requireInput(fields(gate, ['name', 'exitCode', 'evidence'])
        && (gate.exitCode === null || Number.isSafeInteger(gate.exitCode)), 'gate');
      checks.set(gate.name, gate.exitCode === 0 && !!gate.evidence);
      return gate;
    }
    requireInput(fields(gate, ['name', 'latest', 'evidence'])
      && (gate.latest === undefined || gate.latest === receipt.id), 'receipt conflict');
    receipts.delete(gate.name);
    const { id, exitCode, outcome, commandHash, durationMs } = receipt;
    checks.set(gate.name, gate.latest === id && exitCode === 0 && !!gate.evidence);
    return { name: gate.name, evidence: gate.evidence, receiptId: id, exitCode, outcome, commandHash, durationMs };
  });
  requireInput(!receipts.size, 'undeclared receipt');
  const unverified = [];
  for (const item of acceptance) {
    requireInput(fields(item, ['text', 'gates']) && text(item.text) && strings(item.gates)
      && item.gates.every(name => checks.has(name)), 'criterion');
    if (!item.gates.length || item.gates.some(name => !checks.get(name))) unverified.push(item.text);
  }
  const unverifiedGates = gates.filter(g => !checks.get(g.name)).map(g => g.name);
  return { acceptance, gates, gaps, unverified, unverifiedGates };
}

function lineCounts(staged) {
  const raw = run('git', ['diff', ...(staged ? ['--cached'] : []), '--numstat', '-z',
    '--no-textconv', '--no-ext-diff', '--no-renames', '--ita-invisible-in-index', '--']);
  const totals = { added: 0, removed: 0, binary: 0 };
  for (const row of raw.split('\0').filter(Boolean)) {
    const [added, removed] = row.split('\t', 2);
    if (added === '-' && removed === '-') totals.binary++;
    else {
      requireInput(/^\d+$/.test(added) && /^\d+$/.test(removed), 'diff statistics');
      totals.added += Number(added);
      totals.removed += Number(removed);
    }
  }
  return totals;
}

function changes() {
  // Keep both columns even when staged and unstaged edits cancel each other.
  const status = run('git', ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
    '--ignore-submodules=none']);
  return status.split('\0').filter(Boolean).map(row => {
    requireInput(row.length > 3 && row[2] === ' ', 'status');
    return { status: row.slice(0, 2), path: row.slice(3) };
  });
}

function callerHint(query, changed) {
  const line = n => Number.isSafeInteger(n) && n > 0;
  if (query?.ambiguous !== false || query.filteredOut !== false || !text(query.symbol)
    || !Array.isArray(query.targets) || query.targets.length !== 1 || !Array.isArray(query.callers)) return null;
  const target = query.targets[0];
  if (!path(target?.filePath) || !changed.has(target.filePath) || !line(target.startLine)) return null;
  const callers = [];
  for (const caller of query.callers) {
    if (!path(caller?.filePath) || !Array.isArray(caller.lines) || !caller.lines.length
      || !caller.lines.every(line)) return null;
    callers.push({ file: caller.filePath, lines: caller.lines });
  }
  return { symbol: query.symbol, file: target.filePath, line: target.startLine,
    partial: query.truncated !== false, callers };
}

function hashFile(filePath) {
  const hasher = createHash('sha256');
  const buf = Buffer.allocUnsafe(65536);
  const fd = openSync(filePath, 'r');
  try {
    for (;;) {
      const read = readSync(fd, buf, 0, buf.length, null);
      if (read === 0) break;
      hasher.update(buf.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hasher.digest('hex');
}

function indexEntriesByPath(changed) {
  const byPath = new Map();
  if (!changed.size) return byPath;
  const raw = run('git', ['ls-files', '--stage', '-z']);
  for (const row of raw.split('\0')) {
    if (!row) continue;
    const tab = row.indexOf('\t');
    requireInput(tab > 0, 'index stage');
    const filePath = row.slice(tab + 1);
    if (!changed.has(filePath)) continue;
    const meta = row.slice(0, tab).split(' ');
    requireInput(meta.length === 3, 'index stage');
    const [mode, oid, stage] = meta;
    const list = byPath.get(filePath) ?? [];
    list.push([stage, mode, oid]);
    byPath.set(filePath, list);
  }
  for (const list of byPath.values()) {
    list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
  return byPath;
}

function worktreeEntryState(filePath) {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { kind: 'missing' };
    throw error;
  }
  if (stat.isSymbolicLink()) {
    const targetHash = createHash('sha256').update(readlinkSync(filePath, 'buffer')).digest('hex');
    return { kind: 'symlink', targetHash };
  }
  if (stat.isFile()) {
    return {
      kind: 'file',
      size: stat.size,
      exec: process.platform !== 'win32' ? Boolean(stat.mode & 0o111) : null,
      sha256: hashFile(filePath),
    };
  }
  if (stat.isDirectory()) return { kind: 'dir' };
  return { kind: 'other' };
}

function currentBranch() {
  const raw = run('git', ['branch', '--show-current']);
  const name = raw.replace(/\r?\n$/, '');
  return name === '' ? null : name;
}

function computeWorktreeDigest(head, branch, files, changed) {
  const indexed = indexEntriesByPath(changed);
  const sorted = [...files].sort((a, b) =>
    (a.path < b.path ? -1 : a.path > b.path ? 1 : a.status < b.status ? -1 : a.status > b.status ? 1 : 0));
  const entries = sorted.map(item => ({
    status: item.status,
    path: item.path,
    index: indexed.get(item.path) ?? [],
    worktree: worktreeEntryState(item.path),
  }));
  return `sha256:${digest({ version: 1, head, branch, entries })}`;
}

function readFactsInput(positionals) {
  if (positionals.length === 1) {
    return json(positionals[0] === '-' ? 0 : positionals[0]);
  }
  requireInput(!process.stdin.isTTY, 'usage');
  return json(0);
}

function saveReview(file, raw) {
  const parent = realpathSync.native(dirname(file));
  const rel = relative(realpathSync.native('.'), parent);
  requireInput(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel), 'save outside repository');
  writeFileSync(join(parent, basename(file)), raw, { flag: 'wx', mode: 0o600 });
}

function decodeGitPath(token, prefix) {
  let decoded;
  if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
    const inner = token.slice(1, -1);
    const bytes = [];
    const escapes = { a: 0x07, b: 0x08, t: 0x09, n: 0x0a, v: 0x0b, f: 0x0c, r: 0x0d, '"': 0x22, '\\': 0x5c };
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '\\') {
        if (i + 1 >= inner.length) return null;
        const next = inner[i + 1];
        if (Object.hasOwn(escapes, next)) {
          bytes.push(escapes[next]);
          i++;
        } else if (i + 3 < inner.length && /^[0-7]{3}$/.test(inner.slice(i + 1, i + 4))) {
          bytes.push(parseInt(inner.slice(i + 1, i + 4), 8));
          i += 3;
        } else {
          return null;
        }
      } else {
        const cp = inner.codePointAt(i);
        for (const byte of Buffer.from(String.fromCodePoint(cp), 'utf8')) bytes.push(byte);
        if (cp > 0xffff) i++;
      }
    }
    decoded = Buffer.from(bytes).toString('utf8');
  } else {
    // Git appends a trailing tab to unquoted --- / +++ paths containing spaces;
    // paths with literal tabs are always C-quoted by Git.
    decoded = token.endsWith('\t') ? token.slice(0, -1) : token;
  }
  return decoded.startsWith(prefix) ? decoded.slice(prefix.length) : null;
}

function diffHunks(staged) {
  const raw = run('git', ['-c', 'core.quotepath=false', 'diff', ...(staged ? ['--cached'] : []),
    '--unified=0', '--no-textconv', '--no-ext-diff', '--no-renames', '--no-color', '--']);
  const byPath = new Map();
  let inHeader = false;
  let oldPath = null;
  let current = null;
  let isDeleted = false;
  for (const rawLine of raw.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      inHeader = true;
      oldPath = null;
      current = null;
      isDeleted = false;
      continue;
    }
    if (inHeader) {
      if (rawLine.startsWith('--- ')) {
        const target = rawLine.slice(4);
        oldPath = target === '/dev/null' ? null : decodeGitPath(target, 'a/');
        continue;
      }
      if (rawLine.startsWith('+++ ')) {
        const target = rawLine.slice(4);
        if (target === '/dev/null') {
          current = oldPath;
          isDeleted = current !== null;
        } else {
          current = decodeGitPath(target, 'b/');
          isDeleted = false;
        }
        inHeader = false;
        continue;
      }
      if (!rawLine.startsWith('@@ ')) continue;
      inHeader = false;
    }
    if (!current || !rawLine.startsWith('@@ ')) continue;
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rawLine);
    if (!match) continue;
    let label;
    if (isDeleted) {
      const oldStart = Number(match[1]);
      const oldCount = match[2] === undefined ? 1 : Number(match[2]);
      label = oldCount <= 1 ? `-${oldStart}` : `-${oldStart}-${oldStart + oldCount - 1}`;
    } else {
      const start = Number(match[3]);
      const count = match[4] === undefined ? 1 : Number(match[4]);
      label = count <= 1 ? String(start) : `${start}-${start + count - 1}`;
    }
    const list = byPath.get(current) ?? [];
    if (list[list.length - 1] !== label) list.push(label);
    byPath.set(current, list);
  }
  return byPath;
}

function collectHunks() {
  const staged = diffHunks(true);
  const unstaged = diffHunks(false);
  const paths = [...new Set([...staged.keys(), ...unstaged.keys()])].sort();
  const out = {};
  for (const filePath of paths) {
    const entry = {};
    if (staged.has(filePath)) entry.staged = staged.get(filePath);
    if (unstaged.has(filePath)) entry.unstaged = unstaged.get(filePath);
    out[filePath] = entry;
  }
  return out;
}

function main() {
  const { values, positionals } = parseArgs({
    options: { callers: { type: 'string', multiple: true }, cli: { type: 'string' },
      digest: { type: 'boolean', default: false },
      hunks: { type: 'boolean', default: false },
      'save-review': { type: 'string' }, receipt: { type: 'string', multiple: true, default: [] } }, allowPositionals: true,
  });
  requireInput(positionals.length <= 1, 'usage');
  const standaloneDigest = values.digest && positionals.length === 0;
  if (standaloneDigest) {
    requireInput(values.cli === undefined && values['save-review'] === undefined && !values.receipt.length
      && !(values.callers && values.callers.length),
      'standalone --digest does not accept --cli, --save-review, --receipt or --callers');
    const revision = run('git', ['rev-parse', '--show-prefix', '--verify', 'HEAD']);
    const head = /^\r?\n([a-f0-9]{40}|[a-f0-9]{64})\r?\n$/.exec(revision)?.[1];
    requireInput(head, 'run at repository root');
    const branch = currentBranch();
    const files = changes();
    const stats = { staged: lineCounts(true), unstaged: lineCounts(false) };
    const changed = new Set(files.map(f => f.path));
    const worktreeDigest = computeWorktreeDigest(head, branch, files, changed);
    const out = { digestVersion: 1, head, branch, worktreeDigest, fileCount: files.length, changes: files, stats };
    if (values.hunks) out.hunks = collectHunks();
    return out;
  }
  const input = readFactsInput(positionals);
  requireInput(input && typeof input === 'object' && !Array.isArray(input), 'fields');
  const output = values['save-review'];
  const saving = output !== undefined;
  const binding = input.snapshotId !== undefined;
  requireInput(!saving || (isAbsolute(output) && !/[\\/]$/.test(output) && values.cli),
    'save-review requires absolute file path and --cli');
  requireInput(!values.receipt.length || binding, 'receipts require snapshotId');
  requireInput((binding || saving) === (values.cli !== undefined), 'supply both snapshotId and --cli');
  if (values.cli !== undefined) requireInput(isAbsolute(values.cli), 'absolute CLI path required');
  // Reject malformed facts before scanning the worktree. Bind every receipt
  // to the live snapshot before emitting a brief or saving the baseline.
  const receipts = new Map();
  for (const file of values.receipt) {
    const receipt = json(file);
    requireInput(!receipts.has(receipt.name), 'duplicate receipt');
    receipts.set(receipt.name, receipt);
  }
  const facts = evidence(input, new Map(receipts));
  const revision = run('git', ['rev-parse', '--show-prefix', '--verify', 'HEAD']);
  const head = /^\r?\n([a-f0-9]{40}|[a-f0-9]{64})\r?\n$/.exec(revision)?.[1];
  requireInput(head, 'run at repository root');
  const files = changes();
  const stats = { staged: lineCounts(true), unstaged: lineCounts(false) };
  const changed = new Set(files.map(f => f.path));
  const scope = input.scope && new Set(input.scope);
  const outsideScope = scope ? [...changed].filter(file => !scope.has(file)) : null;
  const queries = (values.callers ?? []).map(file => {
    let query;
    try {
      query = json(file);
    } catch {
      // An unavailable optional report must not discard the other lookups.
      return null;
    }
    return callerHint(query, changed);
  });
  let current;
  if (values.cli !== undefined) {
    current = snapshot(values.cli, { requireInstance: saving || values.receipt.length > 0, keepReview: saving });
    requireInput(current.head === head, 'review snapshot');
    if (binding) requireInput(current.id === input.snapshotId, 'snapshot mismatch');
    for (const receipt of receipts.values()) checkReceipt(receipt, current);
  }
  if (saving) saveReview(output, current.raw);
  const result = { head, snapshotId: current?.id ?? null, changes: files, stats, outsideScope,
    callerHints: queries.filter(Boolean), unresolvedLookups: queries.filter(q => !q).length, ...facts };
  if (values.digest) {
    const branch = currentBranch();
    result.branch = branch;
    result.worktreeDigest = computeWorktreeDigest(head, branch, files, changed);
  }
  if (values.hunks) result.hunks = collectHunks();
  return result;
}

try {
  console.log(JSON.stringify(main()));
} catch (error) {
  // Git errors and JSON exceptions can include private content or local paths.
  if (error instanceof BriefError) console.error(error.message);
  console.error('Check facts, receipts and review snapshot. Usage: node review-brief.mjs [facts.json] [--digest] [--hunks] [--callers report.json] [--cli ABSOLUTE_PATH] [--save-review ABSOLUTE_PATH] [--receipt gate.json]');
  process.exitCode = 1;
}
