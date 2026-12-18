import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skill = fileURLToPath(new URL('../../skills/agent-teams/', import.meta.url));
const facts = {
  acceptance: [{ text: '保留边界', gates: ['test'] }],
  gates: [{ name: 'test', exitCode: 0, evidence: 'test:42' }],
  scope: ['view.js', '新增 file.js'],
};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'review brief-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'repo');
  mkdirSync(cwd);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'empty') };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', timeout: 5000 });
  const write = (path, data) => writeFileSync(join(cwd, path), data);
  git('init', '-q', '-b', 'main');
  write('view.js', 'original\n');
  write('old name', 'private contents\n');
  write('.gitignore', 'ignored\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-qm', 'baseline');
  const installed = join(dir, 'installed');
  symlinkSync(skill, installed, process.platform === 'win32' ? 'junction' : 'dir');
  const invoke = (input, ...args) => spawnSync(process.execPath,
    [join(installed, 'scripts/review-brief.mjs'), ...args],
    { cwd, env, input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', timeout: 10000 });
  const brief = (...args) => {
    const r = invoke(...args);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.doesNotMatch(r.stdout, /private contents/);
    return JSON.parse(r.stdout);
  };
  return { cwd, dir, git, write, invoke, brief };
}

test('both reviewers get identical staged, unstaged and new paths without diff bodies', t => {
  const { cwd, git, write, brief } = fixture(t);
  write('view.js', 'private contents\n');
  git('add', 'view.js');
  write('view.js', 'original\n');
  renameSync(join(cwd, 'old name'), join(cwd, '新增 file.js'));
  write('ignored', 'private contents');
  const status = () => git('status', '--porcelain=v1', '-z');
  const before = status();
  const summary = brief(facts);
  assert.deepEqual(summary, brief(facts));
  assert.equal(status(), before);
  assert.equal(summary.head, git('rev-parse', 'HEAD').trim());
  assert.deepEqual(summary.changes, [
    { path: 'old name', status: ' D' },
    { path: 'view.js', status: 'MM' },
    { path: '新增 file.js', status: '??' },
  ]);
  assert.deepEqual(summary.outsideScope, ['old name']);
  assert.deepEqual(summary.stats.staged, { added: 1, removed: 1, binary: 0 });
  assert.deepEqual(summary.stats.unstaged, { added: 1, removed: 2, binary: 0 });
  assert.deepEqual(summary.acceptance, facts.acceptance);
  assert.deepEqual(summary.gates, facts.gates);
  assert.deepEqual(summary.unverified, []);
  assert.equal(summary.snapshotId, null);
  assert.equal(summary.callerHints.length, 0);
});

test('keeps both ends of a rename and separates binary changes from line counts', t => {
  const { git, write, brief, cwd, invoke } = fixture(t);
  git('mv', 'old name', 'new name');
  write('binary', Buffer.from([0, 1]));
  git('add', 'binary');
  const summary = brief(facts);
  assert.deepEqual(summary.changes.map(f => f.path), ['binary', 'new name', 'old name']);
  assert.deepEqual(summary.stats.staged, { added: 1, removed: 1, binary: 1 });
  const noId = invoke(facts, '--cli', join(cwd, 'not-installed'));
  assert.equal(noId.status, 1);
  assert.match(noId.stderr, /snapshotId/);
});

test('shows unresolved requirements, skipped and failed gates, absent evidence and explicit gaps', t => {
  const { brief } = fixture(t);
  const result = brief({
    acceptance: [{ text: 'save', gates: ['lint', 'tests'] }, { text: 'cancel', gates: [] }],
    gates: [{ name: 'lint', exitCode: 0 }, { name: 'tests', exitCode: 1, evidence: 'job:3' },
      { name: 'build', exitCode: null }],
    gaps: ['manual rendering'],
  });
  assert.deepEqual(result.unverified, ['save', 'cancel']);
  assert.deepEqual(result.unverifiedGates, ['lint', 'tests', 'build']);
  assert.deepEqual(result.gaps, ['manual rendering']);
  assert.equal(result.outsideScope, null);
  assert.ok(!('accepted' in result));
});

test('reduces CodeGraph exports to locations and flags ambiguous and truncated lookups', t => {
  const { dir, write, brief } = fixture(t);
  write('view.js', 'changed');
  const file = join(dir, 'callers.json');
  const query = {
    symbol: 'draw', targets: [{ filePath: 'view.js', startLine: 4 }],
    ambiguous: false, filteredOut: false, truncated: false,
    callers: [{ filePath: 'use.js', name: 'render', lines: [20], body: 'private contents' }],
  };
  const result = patch => {
    writeFileSync(file, '\uFEFF' + JSON.stringify({ ...query, ...patch }));
    return brief(facts, '--callers', file);
  };
  const valid = result({});
  assert.deepEqual(valid.callerHints, [{
    symbol: 'draw', file: 'view.js', line: 4, partial: false, callers: [{ file: 'use.js', lines: [20] }],
  }]);
  const broken = join(dir, 'broken.json');
  writeFileSync(broken, '{"symbol":"private contents",');
  const mixed = brief(facts, '--callers', broken, '--callers', file);
  assert.deepEqual(mixed, { ...valid, unresolvedLookups: 1 });
  const missing = brief(facts, '--callers', file, '--callers', join(dir, 'missing.json'));
  assert.deepEqual(missing, mixed);
  assert.equal(result({ truncated: true }).callerHints[0].partial, true);
  for (const patch of [{ ambiguous: true }, { filteredOut: true },
    { targets: [{ filePath: 'other.js', startLine: 1 }] }]) {
    assert.equal(result(patch).unresolvedLookups, 1);
    assert.deepEqual(result(patch).callerHints, []);
  }
});

test('snapshot binding requires matching format, HEAD and reviewed ID', t => {
  const { git, write, invoke, brief } = fixture(t);
  const snapshotId = 'a'.repeat(64);
  const head = git('rev-parse', 'HEAD').trim();
  const input = { ...facts, snapshotId };
  // Node runs this fixture as "node snapshot --review" on every platform.
  const args = ['--cli', process.execPath];
  const stub = (version, head, id) => write('snapshot',
    'if (process.argv[2] !== "--review") process.exit(1); console.log(' +
    JSON.stringify(JSON.stringify({ version, snapshot: { head, id } })) + ');');
  stub(2, head, snapshotId);
  assert.equal(brief(input, ...args).snapshotId, snapshotId);
  for (const [version, ref, id] of [
    [1, head, snapshotId], [2, '0'.repeat(40), snapshotId], [2, head, 'b'.repeat(64)],
  ]) {
    stub(version, ref, id);
    const result = invoke(input, ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /review snapshot|snapshot mismatch/);
  }
});

test('rejects self-evaluations, conflicting gate names, unbound IDs and malformed input without leaking it', t => {
  const { invoke } = fixture(t);
  for (const input of ['{"private contents":', { ...facts, verdict: 'private contents' },
    { ...facts, gates: [{ ...facts.gates[0], logs: 'private contents' }] },
    { ...facts, gates: [...facts.gates, ...facts.gates] }, { ...facts, gates: [] },
    { ...facts, snapshotId: 'a'.repeat(64) }, { ...facts, scope: ['../outside'] }]) {
    const r = invoke(input);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.doesNotMatch(r.stderr, /private contents/);
  }
});
