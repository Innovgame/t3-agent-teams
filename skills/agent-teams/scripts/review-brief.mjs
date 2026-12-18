import { checkReceipt, run, snapshot } from './gate-receipt.mjs';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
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

function saveReview(file, raw) {
  const parent = realpathSync.native(dirname(file));
  const rel = relative(realpathSync.native('.'), parent);
  requireInput(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel), 'save outside repository');
  writeFileSync(join(parent, basename(file)), raw, { flag: 'wx', mode: 0o600 });
}

function main() {
  const { values, positionals } = parseArgs({
    options: { callers: { type: 'string', multiple: true }, cli: { type: 'string' },
      'save-review': { type: 'string' }, receipt: { type: 'string', multiple: true, default: [] } }, allowPositionals: true,
  });
  requireInput(positionals.length <= 1 && (positionals.length || !process.stdin.isTTY), 'usage');
  const input = json(positionals[0] ?? 0);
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
  return { head, snapshotId: current?.id ?? null, changes: files, stats, outsideScope,
    callerHints: queries.filter(Boolean), unresolvedLookups: queries.filter(q => !q).length, ...facts };
}

try {
  console.log(JSON.stringify(main()));
} catch (error) {
  // Git errors and JSON exceptions can include private content or local paths.
  if (error instanceof BriefError) console.error(error.message);
  console.error('Check facts, receipts and review snapshot. Usage: node review-brief.mjs [facts.json] [--callers report.json] [--cli ABSOLUTE_PATH] [--save-review ABSOLUTE_PATH] [--receipt gate.json]');
  process.exitCode = 1;
}
