import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../skills/agent-teams/scripts/inspect-test-inputs.mjs', import.meta.url));

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent teams fixtures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const current = join(root, 'current'), reference = join(root, 'previous run');
  for (const dir of [current, reference]) {
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'tests/共享 setup.js'), 'throw Error("private fixture body")');
    writeFileSync(join(dir, 'config.json'), '{}');
  }
  const invoke = (...args) => spawnSync(process.execPath, [script, ...args],
    { cwd: current, encoding: 'utf8', timeout: 5000 });
  const inspect = (...args) => {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.ok(!result.stdout.includes('private') && !result.stdout.includes('previous run'));
    return JSON.parse(result.stdout);
  };
  return { current, reference, inspect, invoke };
}

test('inspects named inputs without loading fixtures or enumerating their siblings', t => {
  const { current, inspect } = setup(t);
  writeFileSync(join(current, 'tests/private.js'), 'not requested');
  const before = readdirSync(current, { recursive: true });
  const rows = inspect('.\\tests\\共享 setup.js', 'tests/共享 setup.js', './tests/', 'missing/setup.js', 'config.json/child');
  assert.equal(rows[0].path, 'tests/共享 setup.js');
  assert.deepEqual(rows.map(r => r.current.kind), ['file', 'directory', 'missing', 'not-directory']);
  assert.equal(rows[2].current.at, 'missing');
  assert.ok(rows.every(r => !('sameBytes' in r)));
  assert.deepEqual(readdirSync(current, { recursive: true }), before);
});

test('metadata mode never opens fixture contents or lists directories', t => {
  const { current, reference } = setup(t);
  // Trace public fs calls inside the CLI process, including named ESM imports.
  const trace = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { resolve, sep } from 'node:path';
    const root = process.cwd();
    for (const api of [fs, fs.promises]) {
      for (const name of ['readFile', 'readFileSync', 'createReadStream', 'open', 'openSync',
        'readdir', 'readdirSync', 'opendir', 'opendirSync']) {
        const original = api[name];
        if (!original) continue;
        api[name] = function (path, ...args) {
          if (typeof path === 'string' && (resolve(path) === root || resolve(path).startsWith(root + sep))) {
            console.error(name);
          }
          return original.call(this, path, ...args);
        };
      }
    }
    syncBuiltinESMExports();
  `;
  const preload = 'data:text/javascript;base64,' + Buffer.from(trace).toString('base64');
  const run = (...args) => spawnSync(process.execPath,
    ['--import', preload, script, ...args, 'tests', 'tests/共享 setup.js'],
    { cwd: current, encoding: 'utf8', timeout: 5000 });
  const metadata = run();
  assert.equal(metadata.status, 0, metadata.stderr);
  assert.equal(metadata.stderr, '');
  const compare = run('--compare', reference);
  assert.equal(compare.status, 0, compare.stderr);
  assert.match(compare.stderr, /createReadStream|open|readFile/);
  assert.doesNotMatch(compare.stderr, /readdir|opendir/);
});

test('compares named files only and catches drift even when the size is unchanged', t => {
  const { current, reference, inspect } = setup(t);
  writeFileSync(join(current, 'config.json'), '[]');
  writeFileSync(join(current, 'new.js'), '');
  const rows = inspect('--compare', reference, 'tests/共享 setup.js', 'config.json', 'tests', 'new.js');
  assert.deepEqual(rows.map(r => r.sameBytes), [true, false, null, null]);
  assert.equal(rows[3].reference.kind, 'missing');
});

test('stops at junctions and symlinks on either side, including a dangling parent', t => {
  const { current, reference, inspect } = setup(t);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(reference, join(current, 'deps'), type);
  symlinkSync(current, join(reference, 'linked'), type);
  symlinkSync(join(current, 'absent'), join(current, 'broken'), type);
  mkdirSync(join(current, 'linked'));
  writeFileSync(join(current, 'linked/config.json'), '{}');
  const rows = inspect('--compare', reference, 'deps/config.json', 'linked/config.json', 'broken/test.js', 'deps');
  assert.deepEqual(rows[0].current, { kind: 'link', at: 'deps' });
  assert.deepEqual(rows[1].reference, { kind: 'link', at: 'linked' });
  assert.deepEqual(rows[2].current, { kind: 'link', at: 'broken' });
  assert.equal(rows[3].current.kind, 'link');
  assert.ok(rows.every(r => r.sameBytes === null));
});

test('rejects invalid roots or ambiguous paths without echoing input or partial output', t => {
  const { invoke } = setup(t);
  for (const args of [[], ['--compare', 'private-missing', 'test'], ['--compare', 'config.json', 'test'],
    ['tests', '../private'], ['tests/../private'], ['D:/private'], ['/private'], ['..\\private'], ['--private']]) {
    const result = invoke(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private/);
  }
});
