import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const root = fileURLToPath(new URL('../../', import.meta.url));
const start = '<!-- AGENT_TEAMS_START -->';
const end = '<!-- AGENT_TEAMS_END -->';
const routing = windows ? '-InstallRoutingRules' : '--install-routing-rules';
const initConfig = windows ? '-InitConfig' : '--init-config';
const dry = windows ? '-DryRun' : '--dry-run';
const targets = windows ? '-Targets' : '--targets';
const readonly = windows ? '-ReadOnly' : '--read-only';
const sync = windows ? '-Sync' : '--sync';
const timeout = windows ? '-TimeoutSec' : '--timeout';
const read = path => readFileSync(path, 'utf8');

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent teams-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const source = join(dir, 'source');
  const profile = join(dir, 'profile');
  const codex = join(dir, 'codex config');
  const claude = join(dir, 'claude config');
  for (const path of [profile, bin, source]) mkdirSync(path);
  writeFileSync(join(source, 'SKILL.md'), 'test skill');
  // Avoid duplicate case-insensitive Path/PATH keys and inherited Git worktree settings.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(PATH$|HOME$|USERPROFILE$|CODEX_HOME$|CLAUDE_CONFIG_DIR$|GIT_|BASH_ENV$)/i.test(key)));
  Object.assign(env, {
    HOME: profile, USERPROFILE: profile, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude,
    CODEGRAPH_DIR: '.codegraph', PATH: bin + delimiter + process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  });
  function run(command, args, expected = 0) {
    const result = spawnSync(command, args, {
      cwd: dir, env, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
    return result.stdout + result.stderr;
  }
  function script(name, args, expected) {
    const file = join(root, name + (windows ? '.ps1' : '.sh'));
    return windows
      ? run('pwsh', ['-NoProfile', '-NonInteractive', '-File', file, ...args], expected)
      : run('bash', [file, ...args], expected);
  }
  function install(args, expected) {
    const options = windows ? ['-Source', source, '-SkipCodeGraph'] : ['--source', source, '--skip-codegraph'];
    return script('scripts/install', [...options, ...args], expected);
  }
  return { dir, profile, codex, claude, source, bin, env, run, script, install };
}

test('install uses custom skill roots and leaves global rules alone by default', t => {
  const { codex, claude, install } = sandbox(t);
  mkdirSync(claude);
  const rules = join(claude, 'CLAUDE.md');
  writeFileSync(rules, 'private rules');
  install([targets, 'codex,claude']);
  for (const host of [codex, claude]) {
    assert.equal(read(join(host, 'skills', 'agent-teams', 'SKILL.md')), 'test skill');
  }
  assert.equal(existsSync(join(codex, 'AGENTS.md')), false);
  assert.equal(read(rules), 'private rules');
});

test('routing previews without writes, preserves BOM and CodeGraph, updates in place and then skips', t => {
  const { codex, claude, install } = sandbox(t);
  const agents = join(codex, 'AGENTS.md');
  const rules = join(claude, 'CLAUDE.md');
  mkdirSync(claude);
  const original = '\uFEFF# 私有规则\r\n<!-- CODEGRAPH_START -->\r\ncustom\r\n<!-- CODEGRAPH_END -->';
  writeFileSync(rules, original);
  const args = [targets, 'codex,claude', routing];
  const preview = install([...args, dry]);
  assert.match(preview, /DRY RUN.*Create.*AGENTS\.md/);
  assert.ok(preview.lastIndexOf("agent-teams'") < preview.indexOf('routing rules in'));
  assert.match(preview, /DRY RUN.*Update.*CLAUDE\.md/);
  assert.equal(existsSync(codex), false);
  assert.deepEqual(readdirSync(claude), ['CLAUDE.md']);
  assert.equal(read(rules), original);

  install(args);
  const block = read(agents).trimEnd().replaceAll('\r\n', '\n');
  assert.ok(block.startsWith(start) && block.endsWith(end));
  assert.match(block, /agent-teams/);
  assert.equal(read(rules), original + '\r\n\r\n' + block.replaceAll('\n', '\r\n') + '\r\n');
  writeFileSync(agents, `prefix\n${start}\nold\n${end}\nsuffix\n`);
  install(args);
  assert.equal(read(agents), `prefix\n${block}\nsuffix\n`);
  for (const file of [agents, rules]) utimesSync(file, 1000000000, 1000000000);
  install(args);
  for (const file of [agents, rules]) {
    assert.equal(statSync(file).mtimeMs, 1000000000000);
    assert.equal(read(file).split(start).length, 2);
  }
});

test('all routing files are checked before writing if a marker is missing, reversed or duplicated', t => {
  const { codex, claude, install } = sandbox(t);
  mkdirSync(claude);
  const file = join(claude, 'CLAUDE.md');
  for (const invalid of [start, end, [end, start].join('\n'), [start, end, start, end].join('\n')]) {
    const original = 'keep\n' + invalid + '\n';
    writeFileSync(file, original);
    assert.match(install([targets, 'codex,claude', routing], 1), /AGENT_TEAMS/);
    assert.equal(read(file), original);
    assert.equal(existsSync(codex), false);
  }
});

test('routing previews wait for marker validation on every host', t => {
  const { codex, claude, install } = sandbox(t);
  mkdirSync(claude);
  writeFileSync(join(claude, 'CLAUDE.md'), start);
  const output = install([targets, 'codex,claude', routing, dry], 1);
  assert.match(output, /Invalid AGENT_TEAMS/);
  assert.doesNotMatch(output, /DRY RUN.*routing rules/);
  assert.equal(existsSync(codex), false);
});

test('routing and skills expand home-relative host directories', t => {
  const { profile, env, install } = sandbox(t);
  env.CODEX_HOME = '~/custom codex';
  env.CLAUDE_CONFIG_DIR = '~';
  install([targets, 'codex,claude', routing]);
  for (const [host, file] of [[join(profile, 'custom codex'), 'AGENTS.md'], [profile, 'CLAUDE.md']]) {
    assert.equal(read(join(host, 'skills', 'agent-teams', 'SKILL.md')), 'test skill');
    assert.ok(read(join(host, file)).startsWith(start));
  }
});

test('routing rejects the model config path before initialization or installation', t => {
  const { codex, env, install } = sandbox(t);
  env.T3_AGENT_TEAMS_CONFIG = join(codex, 'AGENTS.md');
  assert.match(install([targets, 'codex', routing, initConfig], 1), /overlaps.*config/i);
  assert.equal(existsSync(codex), false);
});

test('routing refuses files changed, created or removed after planning', t => {
  const { codex, env, source, install } = sandbox(t);
  mkdirSync(codex);
  mkdirSync(join(source, 'scripts'));
  const file = join(codex, 'AGENTS.md');
  env.TEST_RULE = file;
  env.T3_AGENT_TEAMS_CONFIG = join(codex, 'models.json');
  // Config initialization runs between routing preflight and the final write.
  writeFileSync(join(source, 'scripts', windows ? 'resolve-models.ps1' : 'resolve-models.sh'), windows
    ? "if ($env:TEST_REMOVE) { [IO.File]::Delete($env:TEST_RULE) } else { [IO.File]::WriteAllText($env:TEST_RULE, 'edit') }\nexit 0\n"
    : 'if [[ -n $TEST_REMOVE ]]; then rm "$TEST_RULE"; else printf edit > "$TEST_RULE"; fi\n');
  for (const operation of ['create', 'change', 'remove']) {
    if (operation !== 'create') writeFileSync(file, 'EDIT');
    env.TEST_REMOVE = operation === 'remove' ? '1' : '';
    assert.match(install([targets, 'codex', routing, initConfig], 1), /changed since preflight/i);
    if (operation === 'remove') assert.equal(existsSync(file), false);
    else assert.equal(read(file), 'edit');
  }
});

test('routing rejects a rule file that is also an install destination', t => {
  const { codex, install } = sandbox(t);
  const dest = join(codex, 'AGENTS.md');
  const output = install([targets, 'codex', windows ? '-Destination' : '--dest', dest, routing], 1);
  assert.match(output, /overlaps/);
  assert.equal(existsSync(codex), false);
});

test('routing permits a linked host directory shared by rules and skills', t => {
  const { dir, codex, install } = sandbox(t);
  const host = join(dir, 'real host');
  mkdirSync(host);
  symlinkSync(host, codex, windows ? 'junction' : 'dir');
  install([targets, 'codex', routing]);
  assert.ok(read(join(host, 'AGENTS.md')).startsWith(start));
  assert.equal(read(join(host, 'skills', 'agent-teams', 'SKILL.md')), 'test skill');
});

test('routing refuses a rule via a directory link before replacing the skill', t => {
  const { dir, codex, install, env } = sandbox(t);
  const old = join(dir, 'old skill');
  const rules = join(old, 'rules.md');
  const skills = join(codex, 'skills');
  const destination = join(skills, 'agent-teams');
  mkdirSync(old);
  mkdirSync(skills, { recursive: true });
  writeFileSync(rules, 'keep\n');
  symlinkSync(old, destination, windows ? 'junction' : 'dir');
  const replace = windows ? ['-Force', '-Mode', 'Copy'] : ['--force', '--mode', 'copy'];
  const file = join(codex, 'AGENTS.md');
  let fileLinks = true;
  for (const target of [destination, old]) {
    const args = [targets, 'codex', ...replace, routing];
    if (fileLinks) {
      try {
        symlinkSync(join(target, 'rules.md'), file, 'file');
      } catch (error) {
        if (!windows || error.code !== 'EPERM') throw error;
        fileLinks = false;
      }
    }
    if (!fileLinks) {
      // A Windows junction still exercises the protected parent without file symlink privileges.
      env.CODEX_HOME = target;
      args.push('-Destination', destination);
    }
    assert.match(install(args, 1), /overlaps/);
    assert.ok(lstatSync(destination).isSymbolicLink());
    assert.equal(read(rules), 'keep\n');
    assert.equal(existsSync(join(old, 'AGENTS.md')), false);
    assert.deepEqual(readdirSync(skills), ['agent-teams']);
    if (fileLinks) rmSync(file);
  }
});

test('a custom destination never implies a routing host', t => {
  const { dir, codex, claude, install } = sandbox(t);
  const dest = join(dir, 'custom');
  assert.match(install([windows ? '-Destination' : '--dest', dest, routing]), /No mapped host/);
  assert.equal(read(join(dest, 'SKILL.md')), 'test skill');
  assert.ok(!existsSync(codex) && !existsSync(claude));
});

if (!windows) {
  test('agents has no routing file and both Gemini targets share one', t => {
    const { profile, install } = sandbox(t);
    assert.match(install([targets, 'agents', routing]), /No mapped host/);
    mkdirSync(join(profile, '.t3/userdata/providers/antigravity/example/config'), { recursive: true });
    const output = install([targets, 'gemini,t3-antigravity', routing]);
    assert.equal(output.split('GEMINI.md').length, 2);
    assert.equal(read(join(profile, '.gemini', 'GEMINI.md')).split(start).length, 2);
  });

  test('routing follows rule symlinks and refuses source and destination aliases', t => {
    const { dir, codex, source, install } = sandbox(t);
    mkdirSync(codex);
    const file = join(codex, 'AGENTS.md');
    for (const parent of [source, join(codex, 'skills', 'agent-teams')]) {
      symlinkSync(join(parent, 'rules'), file);
      assert.match(install([targets, 'codex', routing], 1), /overlaps/);
      assert.equal(existsSync(join(parent, 'rules')), false);
      rmSync(file);
    }
    const real = join(dir, 'custom.md');
    symlinkSync('../custom.md', file);
    writeFileSync(real, 'keep\n');
    install([targets, 'codex', routing]);
    assert.ok(lstatSync(file).isSymbolicLink());
    assert.ok(read(real).startsWith('keep\n\n' + start));
  });
}

function project(t) {
  const { dir, run, script, env, bin } = sandbox(t);
  const repo = join(dir, 'repo');
  run('git', ['init', '-q', repo]);
  const exclude = join(repo, '.git', 'info', 'exclude');
  mkdirSync(join(repo, '.git', 'info'), { recursive: true });
  writeFileSync(exclude, '# keep me\n');
  const index = join(repo, '.codegraph');
  const db = join(index, 'codegraph.db');
  function ensure(args, expected) {
    return script('skills/agent-teams/scripts/ensure-codegraph',
      [windows ? '-RepoPath' : '--repo', repo, ...args], expected);
  }
  function shim() {
    const program = join(bin, 'mock.cjs');
    writeFileSync(program, `
      const [stage, ...flags] = process.argv.slice(2);
      const unsupported = flags.find(f => f === '--local-only' || f === '--quiet');
      if (process.env.TEST_RETRY && unsupported) {
        console.error('unknown option ' + unsupported);
        process.exitCode = 1;
      } else if (process.env.TEST_SLEEP_STAGE === stage) {
        process.stdout.write('x'.repeat(128 * 1024));
        process.stderr.write('x'.repeat(128 * 1024));
        setTimeout(() => {}, 30000);
      } else if (stage === 'status') {
        console.log('Files: 12');
      } else {
        process.exitCode = 3;
      }
    `);
    env.TEST_NODE = process.execPath;
    env.TEST_PROGRAM = program;
    if (windows) writeFileSync(join(bin, 'codegraph.cmd'), '@"%TEST_NODE%" "%TEST_PROGRAM%" %*\r\n');
    else writeFileSync(join(bin, 'codegraph'), '#!/bin/sh\n"$TEST_NODE" "$TEST_PROGRAM" "$@"\n', { mode: 0o755 });
  }
  return { ensure, exclude, index, db, shim, env, bin, run, repo };
}

test('ensure-codegraph rejects conflicting modes and invalid explicit timeouts', t => {
  const { ensure } = project(t);
  assert.match(ensure([readonly, sync], 2), /mutually exclusive/);
  for (const value of ['0', '-1', '1.5', 'bad']) {
    assert.match(ensure([timeout, value], 2), /positive integer/);
  }
});

test('read-only skips exclude, init and sync with a missing, empty or ready index', t => {
  const { ensure, exclude, index, db, shim } = project(t);
  assert.match(ensure([readonly, dry]), /dry-run action=missing_index_readonly .* exclude=skipped/);
  assert.match(ensure([readonly]), /reason=missing_index_readonly dir=\.codegraph root=.+ exclude=skipped/);
  assert.equal(existsSync(index), false);
  mkdirSync(index);
  writeFileSync(db, '');
  assert.match(ensure([readonly]), /reason=missing_index_readonly/);
  writeFileSync(db, 'test db');
  assert.match(ensure([readonly, dry]), /dry-run action=readonly .* exclude=skipped/);
  shim();
  assert.match(ensure([readonly]), /CODEGRAPH=ready action=readonly dir=\.codegraph root=.+ exclude=skipped/);
  assert.equal(read(db), 'test db');
  assert.equal(read(exclude), '# keep me\n');
});

if (windows) {
  test('PowerShell callers capture a timeout on the success stream', t => {
    const { run, repo, shim, env } = project(t);
    shim();
    env.TEST_SLEEP_STAGE = 'init';
    env.TEST_RETRY = '';
    env.TEST_SCRIPT = join(root, 'skills/agent-teams/scripts/ensure-codegraph.ps1');
    env.TEST_REPO = repo;
    const output = run('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
      "$out = & $env:TEST_SCRIPT -RepoPath $env:TEST_REPO -TimeoutSec 2; Write-Output ('CAPTURED=' + ($out -join '|'))"]);
    assert.match(output.trim(), /^CAPTURED=CODEGRAPH=unavailable reason=timeout stage=init timeout=2 dir=\.codegraph root=.+ exclude=added$/);
  });

  const legacy = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  for (const shell of ['pwsh', ...(existsSync(legacy) ? [legacy] : [])]) {
    test(`routing detects config and destination overlaps with 8.3 paths in ${shell}`, t => {
      const { dir, env, source, run } = sandbox(t);
      const folder = join(dir, 'long runner temp');
      mkdirSync(folder);
      const short = execFileSync('cmd.exe', ['/d', '/u', '/c', 'for %I in ("long runner temp") do @echo %~fsI'], {
        cwd: dir, windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf16le', timeout: 5000,
      }).trim();
      const long = realpathSync.native(folder);
      assert.equal(realpathSync.native(short), long);
      if (short.toLowerCase() === long.toLowerCase()) return t.skip('No 8.3 alias on this volume');

      const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        join(root, 'scripts/install.ps1'), '-Source', source, '-SkipCodeGraph', targets, 'codex', routing, dry];
      const rule = join(short, 'codex', 'AGENTS.md');
      env.T3_AGENT_TEAMS_CONFIG = rule;
      // Windows PowerShell can wrap errors mid-word depending on the runner path length.
      const rejection = (...options) => run(shell, [...args, ...options], 1).replace(/\r?\n/g, '');
      // Exercise the runner's all-short input and mixed spellings with a missing parent.
      for (const base of [short, long]) {
        env.CODEX_HOME = join(base, 'codex');
        assert.match(rejection(initConfig), /overlaps.*config/i);
        assert.match(rejection('-Destination', rule), /overlaps/);
        assert.equal(existsSync(env.CODEX_HOME), false);
      }
    });
  }

  test('Windows PowerShell 5.1 terminates an orphan holding stdout', { skip: !existsSync(legacy) }, t => {
    const { run, repo, shim, env, bin, index, db } = project(t);
    shim();
    mkdirSync(index);
    writeFileSync(db, 'test db');
    env.TEST_SCRIPT = join(root, 'skills/agent-teams/scripts/ensure-codegraph.ps1');
    env.TEST_REPO = repo;
    env.TEST_PID = join(bin, 'orphan.pid');
    writeFileSync(env.TEST_PROGRAM, `
      const child = require('node:child_process').spawn(process.execPath,
        ['-e', 'setTimeout(() => {}, 30000)', process.env.TEST_PID],
        // Keep the sleeper alive when the Node parent exits on Windows.
        { stdio: ['ignore', 'inherit', 'ignore'], detached: true, windowsHide: true });
      require('node:fs').writeFileSync(process.env.TEST_PID, String(child.pid));
      process.exit(0);
    `);
    const before = performance.now();
    try {
      const output = run(legacy, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        "$out = & $env:TEST_SCRIPT -RepoPath $env:TEST_REPO -ReadOnly -TimeoutSec 2; Write-Output ('CAPTURED=' + ($out -join '|'))"]);
      assert.match(output.trim(), /^CAPTURED=CODEGRAPH=unavailable reason=timeout stage=status timeout=2 .* exclude=skipped$/);
      assert.ok(performance.now() - before < 10000, 'waited for the inherited pipe');
      const pid = Number(read(env.TEST_PID));
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    } finally {
      if (existsSync(env.TEST_PID)) {
        const pid = Number(read(env.TEST_PID));
        if (pid > 0) {
          try { process.kill(pid); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
      }
    }
  });
}

const bash = windows
  ? [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean).map(dir => join(dir, 'Git', 'bin', 'bash.exe')).find(existsSync)
  : 'bash';

if (bash) {
  function bashStatus(t, body) {
    const { bin, run, index, db } = project(t);
    mkdirSync(index);
    writeFileSync(db, 'test db');
    writeFileSync(join(bin, 'codegraph'), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    const script = join(root, 'skills/agent-teams/scripts/ensure-codegraph.sh').replaceAll('\\', '/');
    return run(bash, ['--noprofile', '--norc', '-c',
      'export PATH="$PWD/bin:$PATH"; exec bash "$1" --repo "$PWD/repo" --read-only --timeout 2', 'bash', script]);
  }

  test('Bash times out when a descendant holds stdout after its parent exits', t => {
    const before = performance.now();
    const output = bashStatus(t, 'sleep 10 &\necho "Files: 12"\nexit 0');
    assert.match(output, /CODEGRAPH=unavailable reason=timeout stage=status timeout=2 /);
    assert.ok(performance.now() - before < 8000, 'waited for the inherited pipe');
  });

  test('Bash reports real CLI exits 124 and 137 as status failures', t => {
    for (const code of [124, 137]) {
      const output = bashStatus(t, 'exit ' + code);
      assert.doesNotMatch(output, /reason=timeout/);
      assert.ok(output.includes(`reason=status_failed exit=${code} `), output);
    }
  });
}

for (const stage of ['status', 'init', 'sync']) {
  test('bounded ' + stage + (stage === 'status' ? ' in read-only mode' : ' compatibility retry'), t => {
    const { ensure, exclude, index, db, shim, env } = project(t);
    shim();
    if (stage !== 'init') {
      mkdirSync(index);
      writeFileSync(db, 'test db');
    }
    env.TEST_RETRY = stage === 'status' ? '' : '1';
    env.TEST_SLEEP_STAGE = stage;
    const args = stage === 'status' ? [readonly] : stage === 'sync' ? [sync] : [];
    const output = ensure([...args, timeout, '2']);
    assert.ok(output.includes(`CODEGRAPH=unavailable reason=timeout stage=${stage} timeout=2 dir=.codegraph root=`), output);
    if (stage === 'status') {
      assert.match(output, /exclude=skipped/);
      assert.equal(read(exclude), '# keep me\n');
    } else {
      assert.match(output, /exclude=added/);
    }
  });
}
