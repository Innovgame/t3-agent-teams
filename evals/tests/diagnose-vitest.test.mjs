import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnose } from '../../skills/agent-teams/scripts/diagnose-vitest.mjs';

const file = 'tests/view.test.ts';
const name = 'camera restores projection';
const passed = { fullName: name, status: 'passed', failureMessages: [] };
const failed = (...messages) => ({ ...passed, status: 'failed', failureMessages: messages });
const suite = (...assertionResults) => ({ name: 'C:\\private\\tests\\view.test.ts', assertionResults });
const report = (...testResults) => ({ success: false, testResults });
const check = (...reports) => diagnose(file, name, reports);

test('matches the whole path suffix and full name, keeping runner failures visible', () => {
  const before = report(suite(failed('AssertionError: private value\n    at private:1')));
  const after = report({ ...suite(failed('error')), name: '/other/not-tests/view.test.ts' },
    { ...suite(passed, { ...failed('bad'), fullName: 'other ' + name }), name: '/tmp/' + file });
  assert.deepEqual(check(before, after), {
    before: { target: 'failed', signal: 'assertion', runnerSuccess: false },
    after: { target: 'passed', runnerSuccess: false },
    transition: 'assertion-to-pass',
  });
});

test('non-assertion errors and mixed failures cannot establish an assertion-to-pass change', () => {
  for (const [signal, messages] of [
    ['dependency', ["Error: Cannot find module 'private'"]],
    ['resource', ['FATAL ERROR: Allocation failed - JavaScript heap out of memory']],
    ['timeout', ['Error: Test timed out in 5000ms.']],
    ['unknown', ["TypeError: Cannot read properties of undefined (reading 'color')"]],
    ['unknown', ['Error: AssertionError in a nested message']],
    ['unknown', []],
    ['mixed', ['AssertionError: mismatch', 'Error: teardown failed']],
  ]) {
    const result = check(report(suite(failed(...messages))), { success: true, testResults: [suite(passed)] });
    assert.equal(result.before.signal, signal);
    assert.equal(result.transition, 'unverified');
  }
});

test('missing, skipped, ambiguous and mismatched targets never count as a reproduction', () => {
  const before = report(suite(failed('AssertionError: mismatch')));
  for (const [target, after] of [
    ['missing', report()], ['missing', report(suite({ ...passed, fullName: 'other' }))],
    ['skipped', report(suite({ ...passed, status: 'pending' }))],
    ['skipped', report(suite({ ...passed, status: 'todo' }))],
    ['ambiguous', report(suite(passed, passed))],
    ['ambiguous', report(suite(passed), { ...suite(), name: '/another/' + file })],
    ['failed', before],
  ]) {
    const result = check(before, after);
    assert.equal(result.after.target, target);
    assert.equal(result.transition, 'unverified');
  }
  assert.equal(check(report(suite(passed)), before).transition, 'pass-to-failure');
  assert.deepEqual(check(before), { before: { target: 'failed', signal: 'assertion', runnerSuccess: false } });
});

test('CLI runs through an installed skill directory link and rejects missing arguments', t => {
  const dir = mkdtempSync(join(tmpdir(), 'vitest linked-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skill = fileURLToPath(new URL('../../skills/agent-teams/', import.meta.url));
  const link = join(dir, 'installed skill');
  symlinkSync(skill, link, process.platform === 'win32' ? 'junction' : 'dir');
  const script = join(link, 'scripts', 'diagnose-vitest.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args],
    { cwd: dir, encoding: 'utf8', timeout: 5000 });
  const before = report(suite(failed('AssertionError: mismatch')));
  writeFileSync(join(dir, 'before.json'), JSON.stringify(before));
  const result = run('--file', file, '--name', name, 'before.json');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), check(before));
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /usage/);
});

test('CLI reports no raw names or messages and rejects malformed reports without partial output', t => {
  const dir = mkdtempSync(join(tmpdir(), 'private vitest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../../skills/agent-teams/scripts/diagnose-vitest.mjs', import.meta.url));
  const invoke = (...paths) => spawnSync(process.execPath, [script, '--file', file, '--name', name, ...paths],
    { cwd: dir, encoding: 'utf8', timeout: 5000 });
  const before = report(suite(failed('AssertionError: private')));
  writeFileSync(join(dir, 'a.json'), '\uFEFF' + JSON.stringify(before));
  writeFileSync(join(dir, 'b.json'), JSON.stringify({ success: true, testResults: [suite(passed)] }));
  const result = invoke('a.json', 'b.json');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).transition, 'assertion-to-pass');
  assert.doesNotMatch(result.stdout + result.stderr, /private|camera|view\.test/);
  for (const invalid of ['{"private":', '{}', JSON.stringify(report({ name: file })),
    JSON.stringify(report(suite({ ...passed, status: 'private' }))),
    JSON.stringify(report(suite({ ...passed, failureMessages: ['private'] })))]) {
    writeFileSync(join(dir, 'b.json'), invalid);
    const error = invoke('a.json', 'b.json');
    assert.equal(error.status, 1);
    assert.equal(error.stdout, '');
    assert.doesNotMatch(error.stderr, /private/);
  }
});
