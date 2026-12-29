import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  return { cwd, dir, git, write, invoke, brief, installed, env };
}

// process.execPath runs the local "snapshot" stub as a portable fake CLI.
function gateFixture(t) {
  const { cwd, dir, git, write, invoke, brief, installed, env } = fixture(t);
  const head = git('rev-parse', 'HEAD').trim();
  const snapshotId = 'a'.repeat(64);
  write('snapshot', [
    "const fs = require('node:fs');",
    "if (process.argv[2] !== '--review' || process.env.GIT_DIR) process.exit(7);",
    "const state = fs.existsSync('changed') ? 'b' : 'a';",
    "const instance = fs.existsSync('other') ? 'e' : 'd';",
    "console.log(JSON.stringify({version:2, files:{}, checksum:'c'.repeat(64), instance:instance.repeat(64), snapshot:{branch:null,head:" +
      JSON.stringify(head) + ",id:state.repeat(64)}}));",
  ].join('\n'));
  const capture = (code, timeout = 5000, path = cwd) => spawnSync(process.execPath,
    [join(installed, 'scripts/capture-gate.mjs'), '--cli', process.execPath, '--name', 'test',
      '--timeout-ms', String(timeout), '--', process.execPath, '-e', code],
    { cwd: path, env: { ...env, GIT_DIR: 'other-git' }, encoding: 'utf8', timeout: 10000 });
  const save = (receipt, file = 'receipt.json') => {
    const path = join(dir, file);
    writeFileSync(path, JSON.stringify(receipt));
    return path;
  };
  const input = (gate = {}) => ({ ...facts, snapshotId, gates: [{ name: 'test', ...gate }] });
  const args = path => ['--cli', process.execPath, '--receipt', path];
  return { capture, save, input, args, write, invoke, brief, cwd };
}

test('captures one command and requires latest-attempt confirmation plus separate coverage evidence', t => {
  const { capture, save, input, args, brief, cwd } = gateFixture(t);
  const result = capture("if(process.env.GIT_DIR)process.exit(8);require('node:fs').appendFileSync('../count','1');console.log('private contents')");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(cwd, '../count'), 'utf8'), '1');
  assert.match(result.stderr, /private contents/);
  assert.doesNotMatch(result.stdout, /private contents|other-git|node\.exe/);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.exitCode, 0);
  assert.match(receipt.commandHash, /^[a-f0-9]{64}$/);
  assert.equal(receipt.before, receipt.after);
  assert.ok(receipt.durationMs >= 0);
  const cli = args(save(receipt));
  const latest = { latest: receipt.id };
  const evidence = { evidence: 'test:42' };
  for (const gate of [{}, latest, evidence]) {
    const report = brief(input(gate), ...cli);
    assert.deepEqual(report.unverifiedGates, ['test']);
    assert.deepEqual(report.unverified, ['保留边界']);
  }
  const report = brief(input({ ...latest, ...evidence }), ...cli);
  assert.deepEqual(report.unverified, []);
  assert.equal(report.gates[0].exitCode, 0);
  assert.equal(report.gates[0].receiptId, receipt.id);
});

test('rejects conflicting, tampered, different-instance, stale and superseded receipts', t => {
  const { capture, save, input, args, invoke, brief, write, cwd } = gateFixture(t);
  const old = JSON.parse(capture('process.exit(0)').stdout);
  const later = capture('process.exit(7)');
  assert.equal(later.status, 7);
  const failed = JSON.parse(later.stdout);
  const gate = input({ latest: failed.id, evidence: 'test:42' });
  const first = save(old), last = save(failed, 'failed.json');
  const baseline = join(cwd, '..', 'review.json');
  assert.equal(invoke(gate, ...args(first), '--save-review', baseline).status, 1);
  assert.equal(existsSync(baseline), false);
  assert.equal(invoke({ ...gate, snapshotId: undefined }, ...args(last), '--save-review', baseline).status, 1);
  assert.equal(existsSync(baseline), false);
  assert.equal(brief(gate, ...args(last), '--save-review', baseline).snapshotId, gate.snapshotId);
  assert.equal(JSON.parse(readFileSync(baseline, 'utf8')).snapshot.id, gate.snapshotId);
  assert.deepEqual(brief(gate, ...args(last)).unverifiedGates, ['test']);
  for (const [a, b] of [[last, last], [first, last], [last, first]]) {
    const result = invoke(gate, ...args(a), '--receipt', b);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /duplicate receipt/);
  }
  for (const result of [invoke(gate, ...args(first)),
    invoke(input({ exitCode: 0 }), ...args(first)), invoke(gate, '--receipt', last),
    invoke(gate, ...args(save({ ...failed, exitCode: 0 }, 'edited.json')))]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
  write('other', '');
  assert.equal(invoke(gate, ...args(last)).status, 1);
  rmSync(join(cwd, 'other'));
  write('changed', '');
  assert.equal(invoke({ ...gate, snapshotId: 'b'.repeat(64) }, ...args(last)).status, 1);
});

test('timeout, changed snapshot and non-root invocation cannot report success', t => {
  const { capture, cwd, save, args, input, invoke } = gateFixture(t);
  const timeout = capture('setTimeout(()=>{},30000)', 75);
  assert.notEqual(timeout.status, 0);
  assert.equal(JSON.parse(timeout.stdout).outcome, 'timeout');
  mkdirSync(join(cwd, 'nested'));
  const nested = capture("require('fs').writeFileSync('ran','')", 5000, join(cwd, 'nested'));
  assert.equal(nested.status, 1);
  assert.equal(nested.stdout, '');
  assert.equal(existsSync(join(cwd, 'nested', 'ran')), false);
  const drift = capture("require('fs').writeFileSync('changed','')");
  assert.notEqual(drift.status, 0);
  const receipt = JSON.parse(drift.stdout);
  assert.equal(receipt.exitCode, 0);
  assert.notEqual(receipt.before, receipt.after);
  assert.equal(invoke({ ...input(), snapshotId: receipt.after }, ...args(save(receipt))).status, 1);
});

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

test('one capture supplies the brief and an exclusive, complete external review baseline', t => {
  const { cwd, dir, git, write, brief, invoke, env } = fixture(t);
  const head = git('rev-parse', 'HEAD').trim();
  const baseline = join(dir, 'review.json');
  const args = ['--cli', process.execPath, '--save-review', baseline];
  const review = {
    version: 2, instance: 'f'.repeat(64), files: { 'private contents': 'a'.repeat(64) },
    snapshot: { head, id: 'b'.repeat(64), branch: 'refs/heads/main' }, checksum: 'c'.repeat(64),
  };
  const raw = JSON.stringify(review, null, 2) + '\n';
  write('snapshot', "require('fs').appendFileSync('../calls','1');process.stdout.write(" + JSON.stringify(raw) + ')');
  env.GIT_TRACE2_EVENT = join(dir, 'git.trace');
  assert.equal(invoke({ ...facts, acceptance: [], snapshotId: review.snapshot.id }, ...args).status, 1);
  assert.equal(existsSync(env.GIT_TRACE2_EVENT), false);
  assert.equal(existsSync(join(dir, 'calls')), false);
  const summary = brief(facts, ...args);
  assert.equal(summary.snapshotId, review.snapshot.id);
  assert.equal(readFileSync(baseline, 'utf8'), raw);
  assert.equal(readFileSync(join(dir, 'calls'), 'utf8'), '1');
  const events = readFileSync(env.GIT_TRACE2_EVENT, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.filter(e => e.event === 'start' && e.argv.includes('rev-parse')).length, 1);
  writeFileSync(baseline, 'keep');
  assert.equal(invoke(facts, ...args).status, 1);
  assert.equal(readFileSync(baseline, 'utf8'), 'keep');
  rmSync(baseline);
  assert.equal(invoke({ ...facts, snapshotId: 'd'.repeat(64) }, ...args).status, 1);
  assert.equal(existsSync(baseline), false);
  const alias = join(dir, 'alias');
  symlinkSync(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const target of [join(cwd, 'saved'), join(alias, 'saved'), '../review.json', baseline + '/']) {
    const result = invoke(facts, '--cli', process.execPath, '--save-review', target);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
  assert.equal(existsSync(join(cwd, 'saved')), false);
  for (const invalid of [{ ...review, files: undefined }, { ...review, extra: 1 },
    { ...review, snapshot: { ...review.snapshot, extra: 1 } }]) {
    write('snapshot', 'console.log(' + JSON.stringify(JSON.stringify(invalid)) + ')');
    assert.equal(invoke(facts, ...args).status, 1);
    assert.equal(existsSync(baseline), false);
  }
});

test('combined HEAD lookup rejects a subdirectory and supports detached HEAD', t => {
  const { cwd, git, installed, env, brief } = fixture(t);
  git('checkout', '-q', '--detach');
  assert.equal(brief(facts).head, git('rev-parse', 'HEAD').trim());
  mkdirSync(join(cwd, 'nested'));
  const result = spawnSync(process.execPath, [join(installed, 'scripts/review-brief.mjs')], {
    cwd: join(cwd, 'nested'), env, input: JSON.stringify(facts), encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /repository root/);
  assert.equal(result.stdout, '');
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
  for (const input of ['{"private contents":', 'null', { ...facts, verdict: 'private contents' },
    { ...facts, gates: [{ ...facts.gates[0], logs: 'private contents' }] },
    { ...facts, gates: [...facts.gates, ...facts.gates] }, { ...facts, gates: [] },
    { ...facts, snapshotId: 'a'.repeat(64) }, { ...facts, scope: ['../outside'] }]) {
    const r = invoke(input);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.doesNotMatch(r.stderr, /private contents/);
  }
});

test('standalone --digest produces a non-blocking deterministic worktree digest sensitive to all changes', t => {
  const { cwd, dir, git, write, installed, env } = fixture(t);
  const runDigest = (args = ['--digest'], opts = {}) => spawnSync(
    process.execPath,
    [join(installed, 'scripts/review-brief.mjs'), ...args],
    { cwd: opts.cwd ?? cwd, env, stdio: opts.input !== undefined ? undefined : ['ignore', 'pipe', 'pipe'],
      input: opts.input, encoding: 'utf8', timeout: 10000 },
  );
  const parseDigest = (args = ['--digest'], opts = {}) => {
    const r = runDigest(args, opts);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.doesNotMatch(r.stdout, /private contents/);
    return JSON.parse(r.stdout);
  };

  // Clean repo baseline: non-blocking with stdio: ignore and deterministic across runs.
  const clean1 = parseDigest();
  const clean2 = parseDigest();
  assert.equal(clean1.digestVersion, 1);
  assert.equal(clean1.head, git('rev-parse', 'HEAD').trim());
  assert.equal(clean1.branch, 'main');
  assert.match(clean1.worktreeDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(clean1.worktreeDigest, clean2.worktreeDigest);
  assert.equal(clean1.fileCount, 0);
  assert.deepEqual(clean1.changes, []);

  // Unstaged edit -> staged -> further unstaged edit -> untracked -> deleted all produce distinct digests.
  const seen = new Set([clean1.worktreeDigest]);
  const expectDistinct = label => {
    const d = parseDigest();
    assert.ok(!seen.has(d.worktreeDigest), `digest did not change after ${label}`);
    seen.add(d.worktreeDigest);
    return d;
  };

  write('view.js', 'edited\n');
  const unstaged = expectDistinct('unstaged edit');
  assert.equal(unstaged.fileCount, 1);
  assert.deepEqual(unstaged.changes, [{ status: ' M', path: 'view.js' }]);

  git('add', 'view.js');
  const staged = expectDistinct('staging');
  assert.deepEqual(staged.changes, [{ status: 'M ', path: 'view.js' }]);

  write('view.js', 'edited again\n');
  expectDistinct('unstaged edit after staging');

  write('新增 file.js', 'private contents\n');
  const withUntracked = expectDistinct('untracked file');
  assert.equal(withUntracked.fileCount, 2);

  write('新增 file.js', 'private contents v2\n');
  expectDistinct('untracked file content edit');

  rmSync(join(cwd, 'old name'));
  const withDeleted = expectDistinct('deletion');
  assert.equal(withDeleted.fileCount, 3);

  // Combined mode with facts file and explicit stdin '-' attaches branch and worktreeDigest without touching snapshotId.
  const factsPath = join(dir, 'facts.json');
  writeFileSync(factsPath, JSON.stringify(facts));
  const combinedFile = parseDigest([factsPath, '--digest']);
  assert.equal(combinedFile.snapshotId, null);
  assert.equal(combinedFile.branch, 'main');
  assert.equal(combinedFile.worktreeDigest, withDeleted.worktreeDigest);
  assert.deepEqual(combinedFile.unverified, []);

  const combinedStdin = parseDigest(['-', '--digest'], { input: JSON.stringify(facts) });
  assert.equal(combinedStdin.worktreeDigest, withDeleted.worktreeDigest);

  // Staged symlink (mode 120000) target changes alter worktreeDigest without leaking the target path.
  const hashTarget = value => execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd, env, input: value, encoding: 'utf8', timeout: 5000,
  }).trim();
  git('update-index', '--add', '--cacheinfo', `120000,${hashTarget('private-target-a')},ext-link`);
  const symA = expectDistinct('staged symlink target A');
  assert.doesNotMatch(JSON.stringify(symA), /private-target-a/);
  git('update-index', '--cacheinfo', `120000,${hashTarget('private-target-b')},ext-link`);
  const symB = expectDistinct('staged symlink target B');
  assert.doesNotMatch(JSON.stringify(symB), /private-target-b/);
  git('rm', '-q', '--cached', '--', 'ext-link');

  // When the OS allows real symlinks (POSIX / Windows Developer Mode), verify worktree symlink hashing too.
  const linkPath = join(cwd, 'wt-link');
  let canSymlink = true;
  try {
    symlinkSync('private-wt-target-a', linkPath);
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES')) canSymlink = false;
    else throw error;
  }
  if (canSymlink) {
    const wtA = expectDistinct('worktree symlink target A');
    assert.doesNotMatch(JSON.stringify(wtA), /private-wt-target-a/);
    rmSync(linkPath, { force: true });
    symlinkSync('private-wt-target-b', linkPath);
    const wtB = expectDistinct('worktree symlink target B');
    assert.doesNotMatch(JSON.stringify(wtB), /private-wt-target-b/);
    rmSync(linkPath, { force: true });
  }

  // Detached HEAD sets branch to null and changes worktreeDigest.
  git('checkout', '-q', '--detach');
  const detached = expectDistinct('detached HEAD');
  assert.equal(detached.branch, null);

  // Explicit '-' with null JSON still rejects malformed facts instead of falling back to standalone digest.
  const nullCombined = runDigest(['-', '--digest'], { input: 'null' });
  assert.equal(nullCombined.status, 1);
  assert.equal(nullCombined.stdout, '');

  // Standalone --digest rejects incompatible flags (including empty string values) and non-root execution.
  for (const bad of [
    ['--digest', '--cli', process.execPath],
    ['--digest', '--cli', ''],
    ['--digest', '--save-review', join(dir, 'out.json')],
    ['--digest', '--receipt', join(dir, 'r.json')],
    ['--digest', '--callers', join(dir, 'c.json')],
  ]) {
    const r = runDigest(bad);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
  }
  mkdirSync(join(cwd, 'nested'));
  const sub = runDigest(['--digest'], { cwd: join(cwd, 'nested') });
  assert.equal(sub.status, 1);
  assert.match(sub.stderr, /repository root/);
});

test('--hunks emits compact line-range anchors for staged and unstaged changes without leaking source contents', t => {
  const { cwd, dir, git, write, installed, env } = fixture(t);
  write('view.js', 'line1\nline2\nline3\nline4\nline5\n');
  write('中文文件.js', 'a\nb\nc\n');
  write('hunk-after-plusplus.js', 'h1\nh2\nh3\nh4\nh5\nh6\n');
  git('add', 'view.js', '中文文件.js', 'hunk-after-plusplus.js');
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-qm', 'seed lines');

  // Stage a change on line 2, then make an unstaged change on lines 4-5, added lines starting with '++ '
  // (which render as '+++ ' in unified diff), a UTF-8 filename edit, and a deleted file.
  write('view.js', 'line1\nsecret-staged-line\nline3\nline4\nline5\n');
  git('add', 'view.js');
  write('view.js', 'line1\nsecret-staged-line\nline3\n++ count;\n++ b/SECRET_LEAK\nline5\n');
  write('中文文件.js', 'a\nsecret-unicode\nc\n');
  write('hunk-after-plusplus.js', '++ b/PHANTOM_PATH\nh2\nh3\nh4\nh5\nchanged-tail\n');
  rmSync(join(cwd, 'old name'));

  const runBrief = (args, input) => spawnSync(
    process.execPath,
    [join(installed, 'scripts/review-brief.mjs'), ...args],
    { cwd, env, stdio: input !== undefined ? undefined : ['ignore', 'pipe', 'pipe'], input, encoding: 'utf8', timeout: 10000 },
  );

  const standalone = runBrief(['--digest', '--hunks']);
  assert.equal(standalone.status, 0, standalone.stderr);
  assert.doesNotMatch(standalone.stdout, /secret-staged-line|SECRET_LEAK|PHANTOM_PATH|secret-unicode|private contents|changed-tail/);
  const parsed = JSON.parse(standalone.stdout);
  assert.deepEqual(parsed.hunks, {
    'hunk-after-plusplus.js': { unstaged: ['1', '6'] },
    'old name': { unstaged: ['-1'] },
    'view.js': { staged: ['2'], unstaged: ['4-5'] },
    '中文文件.js': { unstaged: ['2'] },
  });

  // Combined mode with facts file attaches hunks both with and without --digest.
  const factsPath = join(dir, 'facts.json');
  writeFileSync(factsPath, JSON.stringify({
    acceptance: [{ text: '保留边界', gates: ['test'] }],
    gates: [{ name: 'test', exitCode: 0, evidence: 'test:42' }],
  }));
  for (const args of [[factsPath, '--digest', '--hunks'], [factsPath, '--hunks']]) {
    const combined = runBrief(args);
    assert.equal(combined.status, 0, combined.stderr);
    assert.doesNotMatch(combined.stdout, /secret-staged-line|SECRET_LEAK|PHANTOM_PATH|secret-unicode|private contents|changed-tail/);
    assert.deepEqual(JSON.parse(combined.stdout).hunks, parsed.hunks);
  }
});
