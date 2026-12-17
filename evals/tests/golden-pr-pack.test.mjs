import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadBench, score } from '../scripts/score-review-bench.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = join(root, 'scripts', 'build-golden-pr-pack.mjs');
const temp = mkdtempSync(join(tmpdir(), 'agent-teams-pr-'));
const repo = join(temp, 'source repo');
const manifest = join(temp, 'manifest.json');
const long = 'src/' + '目录'.repeat(20) + ' 长路径.js';
const read = path => readFileSync(path, 'utf8');
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'core.autocrlf=false',
  '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function revision(subject, changes, parent) {
  for (const [file, data] of Object.entries(changes)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), data);
  }
  git('add', '--all');
  const sha = git('commit-tree', git('write-tree'), ...(parent ? ['-p', parent] : []), '-m', subject);
  git('update-ref', 'HEAD', sha);
  return sha;
}

function run(...args) {
  return spawnSync(process.execPath, [script, '--repo', repo, ...args], { encoding: 'utf8', timeout: 30000 });
}

function success(...args) {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

function pack(out, cases, ...args) {
  writeFileSync(manifest, JSON.stringify({ cases }));
  return ['--manifest', manifest, '--out', out, ...args];
}

function reject(pattern, ...args) {
  const result = run(...args);
  assert.equal(result.status, 1);
  assert.match(result.stderr, pattern);
}

const feature = { id: 'G01-cart', blindId: 'B17', exclude: ['generated/*'] };
const clean = { id: 'G02-tidy', blindId: 'B04', spec: '调整格式。\n' };
const source = 'let x = 0;\n' + '// context\n'.repeat(12) + 'export default x;\n';
const manual = {
  id: 'cart', severity: 'P0', file: long, lineRange: [1, 1], keywords: ['quantity', 'cart'],
};

before(() => {
  mkdirSync(repo);
  git('init', '--quiet');
  feature.base = revision('bootstrap', {
    'README.md': 'start\n', 'src/tidy.js': 'let y=0;\n', '.gitattributes': '*.js filter=fixture\n',
  });
  feature.head = revision('feat: cart', {
    [long]: source, 'nested/package-lock.json': '{}\n', 'image.png': Buffer.from([0, 255]),
    'generated/output.js': 'ignored\n',
  }, feature.base);
  clean.base = feature.head;
  clean.head = revision('refactor: whitespace', { 'src/tidy.js': 'let y = 0;\n' }, clean.base);
  feature.fix = revision('fix: future quantity', {
    [long]: source.replace('0', '42').replace('default x', 'default x + 1'),
    'generated/output.js': 'ignored again\n', 'nested/package-lock.json': '{"v":2}\n',
  }, clean.head);
  revision('hotfix: notes', { 'README.md': 'docs\n', 'pnpm-lock.yaml': 'v: 2\n' }, feature.fix);
  git('config', 'filter.fixture.smudge', 'false');
  git('config', 'filter.fixture.required', 'true');
  writeFileSync(join(repo, long), 'local edits\n');
});
after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test('scan skips non-code fixes, finds the overlapping ancestor and emits usable manifest JSON', () => {
  const scan = JSON.parse(success('--scan', '--json'));
  assert.equal(scan.scanned, 5);
  assert.equal(scan.candidates.length, 1);
  const [pair] = scan.candidates;
  assert.deepEqual([pair.fixSha, pair.candidateHeadSha, pair.base], [feature.fix, feature.head, feature.base]);
  assert.deepEqual(pair.overlapFiles.sort(), ['generated/output.js', long]);
  assert.equal(scan.manifest.cases[0].fix, feature.fix);
  assert.equal(JSON.parse(success('--scan', '--json', '--limit', '2')).candidates.length, 0);
  assert.match(success('--scan'), /fix: future quantity.*feat: cart/);
  writeFileSync(manifest, JSON.stringify(scan));
  assert.match(success('--manifest', manifest, '--out', join(temp, 'scan')), /--bench .*answer-key/);
});

test('blind snapshot preserves head bytes and PAX paths, separates answers and scores merged hunks', () => {
  const index = join(repo, '.git', 'index');
  const beforeIndex = readFileSync(index);
  const out = join(temp, 'pack');
  const result = JSON.parse(success(...pack(out, [feature, clean], '--json')));
  assert.deepEqual([result.total, result.clean, result.drafts], [2, 1, 1]);
  const blind = join(out, 'blind');
  const dir = join(blind, feature.blindId);
  const key = join(out, 'answer-key');
  assert.deepEqual(readdirSync(out).sort(), ['answer-key', 'blind']);
  assert.deepEqual(readdirSync(dir).sort(), ['changed-files.txt', 'patch.diff', 'repo', 'spec.md']);
  for (const file of readdirSync(blind, { recursive: true })) {
    assert.doesNotMatch(file, /(^|[\\/])(\.git|golden\.json|fix\.diff|mapping\.json|draft-notes\.md)$/);
  }
  assert.equal(read(join(dir, 'repo', long)), source);
  assert.equal(read(join(dir, 'repo', 'src/tidy.js')), 'let y=0;\n');
  assert.deepEqual(readFileSync(join(dir, 'repo', 'image.png')), Buffer.from([0, 255]));
  assert.equal(read(join(dir, 'repo', 'nested/package-lock.json')), '{}\n');
  assert.equal(read(join(dir, 'changed-files.txt')), long + '\n');
  const patch = read(join(dir, 'patch.diff'));
  assert.match(patch, /\+let x = 0;/);
  assert.doesNotMatch(patch, /package-lock|image\.png|generated|42;|\r/);
  assert.match(read(join(dir, 'spec.md')), /feat: cart/);
  assert.doesNotMatch(read(join(dir, 'spec.md')), /future|quantity|clean|G01/);
  assert.equal(read(join(blind, clean.blindId, 'spec.md')), clean.spec);
  const map = JSON.parse(read(join(key, 'mapping.json')));
  assert.equal(map.mapping.B17, feature.id);
  assert.equal(map.cases[0].fix, feature.fix);
  assert.match(read(join(key, feature.id, 'fix.diff')), /\+let x = 42;/);
  assert.match(read(join(key, feature.id, 'draft-notes.md')), /校准/);
  const bench = loadBench(key);
  assert.equal(bench[0].tier, 'Golden-PR');
  assert.equal(bench[1].isCleanControl, true);
  assert.equal(bench[0].defects.length, 1);
  const [d] = bench[0].defects;
  assert.deepEqual([d.file, d.lineRange, d.severity], [long, [1, 14], 'P1']);
  assert.ok(d.keywords.includes('quantity') && d.keywords.length >= d.minKeywordHits);
  const finding = { file: long, line: 14, severity: 'P1', title: d.keywords.join(' '), description: '' };
  const run = score(bench, { cases: { [feature.id]: [finding], [clean.id]: [] } });
  assert.deepEqual([run.tp, run.fp, run.fn, run.cleanCases], [1, 0, 0, 1]);
  assert.deepEqual(readFileSync(index), beforeIndex);
  assert.equal(read(join(repo, long)), 'local edits\n');
});

test('nonempty output needs force, invalid goldens preserve prior files and manual defects round trip', () => {
  const out = join(temp, 'manual');
  mkdirSync(out);
  const marker = join(out, 'keep');
  writeFileSync(marker, 'keep');
  const item = { ...feature, title: 'Cart', defects: [manual] };
  reject(/--force/, ...pack(out, [item]));
  reject(/Invalid defect/, ...pack(out, [{ ...item, defects: [{ ...manual, severity: 'P3' }] }], '--force'));
  assert.equal(read(marker), 'keep');
  success(...pack(out, [item], '--force'));
  assert.ok(!existsSync(marker));
  const key = join(out, 'answer-key');
  assert.ok(!existsSync(join(key, item.id, 'draft-notes.md')));
  const bench = loadBench(key);
  assert.deepEqual(bench[0].defects, [manual]);
  const finding = { file: long, line: 15, severity: 'P0', title: 'cart', description: 'quantity' };
  const prediction = { cases: { [item.id]: [finding] } };
  assert.equal(score(bench, prediction).pending, 1);
  assert.equal(score(bench, prediction, undefined, 'legacy').tp, 1);
});

test('output boundaries reject repo, parent, missing descendant and directory alias even with force', () => {
  const alias = join(temp, 'alias');
  symlinkSync(repo, alias, 'junction');
  for (const out of [repo, temp, join(repo, 'new', 'pack'), join(alias, 'new', 'pack')]) {
    reject(/--out/, ...pack(out, [feature], '--force'));
  }
  assert.ok(!existsSync(join(repo, 'new')));
  assert.equal(read(join(repo, long)), 'local edits\n');
});

test('case IDs, duplicate blind IDs, invalid refs, reversed history and exposed fixes are rejected', () => {
  const out = join(temp, 'invalid');
  for (const [changes, pattern] of [
    [{ id: 'G01-../bad' }, /id/], [{ blindId: '..' }, /blindId/], [{ blindId: 'a\\b' }, /blindId/],
    [{ head: '--help' }, /rev-parse/], [{ base: feature.fix }, /ancestor/],
    [{ fix: feature.head }, /contains fix/], [{ fix: feature.base }, /contains fix/],
  ]) reject(pattern, ...pack(out, [{ ...feature, ...changes }]));
  reject(/duplicate blindId/, ...pack(out, [feature, { ...clean, blindId: 'b17' }]));
  assert.ok(!existsSync(out));
});
