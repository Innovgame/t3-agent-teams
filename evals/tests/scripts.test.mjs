import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  renameSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const bash = windows
  ? [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean).map(dir => join(dir, 'Git', 'bin', 'bash.exe')).find(existsSync)
  : 'bash';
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
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const bin = join(dir, 'bin');
  const source = join(dir, 'source');
  const profile = join(dir, 'profile');
  const codex = join(dir, 'codex config');
  const claude = join(dir, 'claude config');
  for (const path of [profile, bin, source]) mkdirSync(path);
  writeFileSync(join(source, 'SKILL.md'), 'test skill');
  // Avoid duplicate case-insensitive Path/PATH keys and inherited Git worktree settings.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(PATH$|HOME$|USERPROFILE$|XDG_CONFIG_HOME$|CODEX_HOME$|CLAUDE_CONFIG_DIR$|GIT_|BASH_ENV$)/i.test(key)));
  Object.assign(env, {
    HOME: profile, USERPROFILE: profile, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude,
    XDG_CONFIG_HOME: join(dir, 'xdg-config'),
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

function modelFixture(t) {
  const { dir, env, script } = sandbox(t);
  const config = join(dir, 'global.json');
  env.T3_AGENT_TEAMS_CONFIG = config;
  const json = windows ? '-Json' : '--json';
  const resolve = (args = [], code = 0) => script('skills/agent-teams/scripts/resolve-models', [json, ...args], code);
  return {
    set: (value, layer) => writeFileSync(layer ? join(dir, layer) : config, JSON.stringify(value)),
    read: args => JSON.parse(resolve(args)),
    invalid: () => assert.match(resolve([], 1), /MODELS=invalid/),
  };
}

test('routine review is an explicit mode, separate from base effort and fallback options', t => {
  const { set, read: resolveModel, invalid } = modelFixture(t);
  const schema = JSON.parse(read(join(root, 'skills/agent-teams/schemas/models.schema.json')));
  const base = resolveModel().roles.logic_reviewer;
  assert.equal(base.options.reasoningEffort, 'xhigh');
  assert.equal(base.modes.routine_review.reasoningEffort, 'high');
  assert.deepEqual(Object.keys(schema.definitions.logic_reviewerModes.properties).sort(), Object.keys(base.modes).sort());
  set({ roles: { logic_reviewer: {
    options: { serviceTier: 'default' }, modes: { routine_review: { reasoningEffort: 'medium' } },
    fallbacks: [{ providerInstanceId: 'other', model: 'backup', options: { effort: 'deep' } }],
  } } });
  const role = resolveModel().roles.logic_reviewer;
  assert.deepEqual(role.modes.routine_review, { serviceTier: 'default', reasoningEffort: 'medium' });
  assert.equal(role.options.reasoningEffort, 'xhigh');
  assert.equal(role.trustedFallbacks[0].modes.routine_review, undefined);
  set({ roles: { logic_reviewer: { providerInstanceId: 'other', model: 'custom' } } });
  assert.equal(resolveModel().roles.logic_reviewer.modes.routine_review, undefined);
  set({ roles: { builder: { modes: { routine_review: {} } } } });
  invalid();
});

test('temporary Astra pins all targets, preserves approvals and separates review consent', t => {
  const { set, read } = modelFixture(t);
  const temporary = { profile: 'astra-only', disabledProviders: ['antigravity'] };
  set({ temporary });
  set({ roles: { builder: { model: 'other', options: { custom: true } } } }, '.t3-agent-teams.json');
  const result = read();
  assert.equal(result.approvalRequired, true);
  assert.equal(result.roles.builder.needsApproval, true);
  assert.equal(result.temporary.allowSameFamilyReview, false);
  assert.equal(Object.keys(result.roles).length, 7);
  for (const role of Object.values(result.roles)) {
    assert.equal(role.model, 'gpt-6.3-astra');
    assert.equal(role.providerInstanceId, 'codex');
    assert.deepEqual(Object.keys(role.options), ['reasoningEffort']);
    assert.deepEqual(role.trustedFallbacks, []);
    assert.deepEqual(role.fallbacks, []);
  }
  assert.equal(result.roles.logic_reviewer.modes.code_review_max.reasoningEffort, 'max');
  assert.equal(result.roles.logic_reviewer.modes.routine_review.reasoningEffort, 'high');
  assert.equal(result.roles.global_reviewer.options.reasoningEffort, 'xhigh');
  assert.equal(result.roles.global_reviewer.modes.deep.reasoningEffort, 'xhigh');
  assert.equal(result.roles.builder.modes.hard_coding.reasoningEffort, 'xhigh');
  set({ temporary: { ...temporary, disabledProviders: ['codex'] } });
  for (const role of Object.values(read().roles)) {
    assert.equal(role.blocked, true);
    assert.equal(role.model, null);
  }
});

test('temporary provider block uses only remaining user targets in order', t => {
  const { set, read } = modelFixture(t);
  const target = { providerInstanceId: 'codex', model: 'a', options: { test: true }, modes: { deep: { extra: true } } };
  const denied = { providerInstanceId: 'antigravity', model: 'b' };
  set({ temporary: { disabledProviders: ['antigravity'], allowSameFamilyReview: true },
    roles: { researcher: { fallbacks: [denied, target, { ...target, model: 'c' }] },
      builder: { fallbacks: [denied] } } });
  set({ roles: { researcher: { fallbacks: [{ ...target, model: 'untrusted' }] } } }, '.t3-agent-teams.json');
  const { roles, temporary } = read();
  assert.equal(temporary.allowSameFamilyReview, true);
  assert.equal(roles.researcher.model, 'a');
  assert.equal(roles.researcher.fallbackPromoted, true);
  assert.equal(roles.builder.fallbackPromoted, undefined);
  assert.deepEqual(roles.researcher.modes.deep, { test: true, extra: true });
  assert.deepEqual(roles.researcher.trustedFallbacks.map(item => item.model), ['c']);
  assert.equal(roles.researcher.needsApproval, true);
  assert.equal(roles.designer.blocked, true);
  assert.deepEqual(roles.builder.trustedFallbacks, []);
  assert.deepEqual(roles.builder.fallbacks, []);
});

test('temporary IDs match exactly and CLI consent stays independent of routing', t => {
  const { set, read, invalid } = modelFixture(t);
  set({ temporary: { profile: 'astra\u0000-only' } });
  invalid();
  set({ temporary: { disabledProviders: ['codex', 'caf\u00e9'] },
    roles: { designer: { providerInstanceId: 'cafe\u0301', model: 'test' } } });
  const consent = read([windows ? '-AllowSameFamilyReview' : '--allow-same-family-review']);
  assert.equal(consent.temporary.allowSameFamilyReview, true);
  assert.equal(consent.roles.designer.providerInstanceId, 'cafe\u0301');
  assert.equal(consent.roles.builder.blocked, true);
  const pinned = read([windows ? '-AstraOnly' : '--astra-only']);
  assert.equal(pinned.temporary.allowSameFamilyReview, false);
  assert.equal(pinned.roles.designer.blocked, true);
});

test('temporary expiry restores original routing and invocation flags do not persist', t => {
  const { set, read, invalid } = modelFixture(t);
  const temporary = { profile: 'astra-only', allowSameFamilyReview: true };
  set({ temporary: { ...temporary, expiresAt: '2000-01-01T00:00:00Z' } });
  assert.equal(read().temporary, undefined);
  const once = read(windows ? ['-AstraOnly', '-AllowSameFamilyReview'] : ['--astra-only', '--allow-same-family-review']);
  assert.equal(once.temporary.allowSameFamilyReview, true);
  assert.equal(once.roles.designer.providerInstanceId, 'codex');
  assert.equal(read().roles.designer.providerInstanceId, 'antigravity');
  set({ temporary: { ...temporary, expiresAt: '2096-02-29T23:59:59Z' } });
  assert.equal(read().roles.designer.providerInstanceId, 'codex');
  for (const bad of [{ expiresAt: '2001-02-29T00:00:00Z' }, { disabledProviders: 'x' },
    { disabledModels: 'antigravity/gemini-helium' }, { disabledModels: ['antigravity'] },
    { disabledModels: ['/model'] }, { disabledModels: ['antigravity/'] }, { disabledModels: [' /m'] },
    { disabledModels: ['codex /gpt-6.3-astra'] }, { disabledModels: ['codex/ gpt-6.3-astra'] },
    { disabledModels: ['codex/gpt-6.3-astra '] }, { disabledModels: ['antigravity/foo/bar'] },
    { disabledModels: ['codex/gpt-6.3-astra\n'] }, { disabledModels: ['a\u0000/b'] }, { disabledModels: ['a\u0007/b'] },
    { allowSameFamilyReview: 'true' }, { profile: 'unknown' }, { other: true }]) {
    set({ temporary: bad });
    invalid();
  }
  set({});
  for (const file of ['.t3-agent-teams.json', '.t3-agent-teams.local.json']) {
    set({ temporary }, file);
    invalid();
    set({}, file);
  }
});

test('temporary.disabledModels blocks only named models and flags no-expiry user policies', t => {
  const { set, read: resolveModel } = modelFixture(t);
  const { dir, env, script } = sandbox(t);
  const config = join(dir, 'global.json');
  env.T3_AGENT_TEAMS_CONFIG = config;
  const runText = (args = []) => script('skills/agent-teams/scripts/resolve-models', args, 0);

  // Model-level disable blocks only the exact provider/model, leaving sibling models enabled.
  set({
    temporary: { disabledModels: ['antigravity/gemini-helium'] },
    roles: {
      researcher: {
        providerInstanceId: 'antigravity',
        model: 'gemini-helium',
        fallbacks: [
          { providerInstanceId: 'antigravity', model: 'gemini-helium' },
          { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'high' } },
        ],
      },
    },
  });
  const parsed = resolveModel();
  assert.equal(parsed.temporary.noExpiry, true);
  assert.deepEqual(parsed.temporary.disabledModels, ['antigravity/gemini-helium']);
  assert.equal(parsed.roles.global_reviewer.providerInstanceId, 'antigravity');
  assert.equal(parsed.roles.global_reviewer.model, 'gemini-4-neon');
  assert.equal(parsed.roles.researcher.model, 'gemini-4-neon');
  assert.equal(parsed.roles.researcher.fallbackPromoted, true);
  assert.deepEqual(parsed.roles.researcher.trustedFallbacks, []);

  // With expiresAt, noExpiry is omitted in both JSON and summary text.
  set({ temporary: { disabledModels: ['antigravity/gemini-helium'], expiresAt: '2096-02-29T23:59:59Z' } });
  const dated = resolveModel();
  assert.equal(dated.temporary.noExpiry, undefined);

  // Exhausting fallbacks via disabledModels (including under astra-only) blocks roles cleanly.
  set({ temporary: { profile: 'astra-only', disabledModels: ['codex/gpt-6.3-astra'], expiresAt: '2096-02-29T23:59:59Z' } });
  const blockedAll = resolveModel();
  for (const role of Object.values(blockedAll.roles)) {
    assert.equal(role.blocked, true);
    assert.equal(role.model, null);
  }

  // CLI-only flags without a user temporary block never report noExpiry.
  set({});
  const cliOnly = resolveModel([windows ? '-AstraOnly' : '--astra-only']);
  assert.equal(cliOnly.temporary.noExpiry, undefined);

  writeFileSync(config, JSON.stringify({ temporary: { disabledModels: ['antigravity/gemini-helium'] } }));
  assert.match(runText(), /temporary=active sameFamily=false noExpiry=true/);
  writeFileSync(config, JSON.stringify({ temporary: { disabledModels: ['antigravity/gemini-helium'], expiresAt: '2096-02-29T23:59:59Z' } }));
  assert.doesNotMatch(runText(), /noExpiry=true/);
  writeFileSync(config, JSON.stringify({ temporary: { disabledModels: ['codex/gpt-6.3-astra'], expiresAt: '2096-02-29T23:59:59Z' } }));
  assert.match(runText(), /blocked=builder,logic_reviewer,visual_reviewer/);
  writeFileSync(config, JSON.stringify({}));
  assert.doesNotMatch(runText([windows ? '-AstraOnly' : '--astra-only']), /noExpiry=true/);
});

test('resolve-models supports neon-only profile, crossFamily diagnostics, and expired/same-family warnings', t => {
  const { set, read: resolveModel, invalid } = modelFixture(t);
  const { dir, env, script, run } = sandbox(t);
  const config = join(dir, 'global.json');
  env.T3_AGENT_TEAMS_CONFIG = config;
  const runText = (args = []) => script('skills/agent-teams/scripts/resolve-models', args, 0);
  const runFail = (args = []) => script('skills/agent-teams/scripts/resolve-models', args, 1);

  // Layer 0 defaults have healthy cross-family pairings and zero warnings.
  const defaults = resolveModel();
  assert.deepEqual(defaults.warnings, []);
  assert.deepEqual(defaults.crossFamily, {
    dualReview: true,
    builderVsLogicReview: false,
    builderVsGlobalReview: true,
    designVsVisualReview: true,
  });

  // All-same-family static user config emits explicit warnings in JSON and text summary.
  const allAstra = Object.fromEntries(
    ['orchestrator', 'builder', 'researcher', 'logic_reviewer', 'global_reviewer', 'designer', 'visual_reviewer']
      .map(role => [role, { providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'medium' } }]),
  );
  set({ roles: allAstra, temporary: { disabledModels: ['antigravity/gemini-helium'], expiresAt: '2000-01-01T00:00:00Z' } });
  const staleAllAstra = resolveModel();
  assert.equal(staleAllAstra.temporary, undefined);
  assert.deepEqual(staleAllAstra.crossFamily, {
    dualReview: false,
    builderVsLogicReview: false,
    builderVsGlobalReview: false,
    designVsVisualReview: false,
  });
  assert.deepEqual(staleAllAstra.warnings, [
    'temporary_expired',
    'same_family_dual_review',
    'same_family_all_reviewers_as_builder',
    'same_family_ui_review',
  ]);
  writeFileSync(config, JSON.stringify({ roles: allAstra, temporary: { disabledModels: ['antigravity/gemini-helium'], expiresAt: '2000-01-01T00:00:00Z' } }));
  assert.match(runText([windows ? '-Check' : '--check']), /warnings=temporary_expired,same_family_dual_review,same_family_all_reviewers_as_builder,same_family_ui_review/);

  // neon-only profile pins all 7 roles to antigravity/gemini-4-neon and caps max -> xhigh.
  set({});
  const neonArgs = windows ? ['-Profile', 'neon-only'] : ['--profile', 'neon-only'];
  const neon = resolveModel(neonArgs);
  assert.equal(neon.temporary.profile, 'neon-only');
  assert.equal(neon.temporary.allowSameFamilyReview, false);
  for (const role of Object.values(neon.roles)) {
    assert.equal(role.providerInstanceId, 'antigravity');
    assert.equal(role.model, 'gemini-4-neon');
    assert.deepEqual(Object.keys(role.options), ['thought_level']);
    assert.deepEqual(role.fallbacks, []);
    assert.deepEqual(role.trustedFallbacks, []);
  }
  assert.equal(neon.roles.logic_reviewer.options.thought_level, 'xhigh');
  assert.equal(neon.roles.logic_reviewer.modes.code_review_max.thought_level, 'xhigh');
  assert.equal(neon.roles.builder.options.thought_level, 'high');
  assert.deepEqual(neon.warnings, [
    'same_family_dual_review',
    'same_family_all_reviewers_as_builder',
    'same_family_ui_review',
  ]);

  // -NeonOnly / --neon-only switch matches -Profile neon-only; disabling antigravity/gemini-4-neon blocks all roles.
  const neonSwitch = resolveModel([windows ? '-NeonOnly' : '--neon-only']);
  assert.equal(neonSwitch.roles.builder.model, 'gemini-4-neon');
  set({ temporary: { profile: 'neon-only', disabledModels: ['antigravity/gemini-4-neon'], expiresAt: '2096-02-29T23:59:59Z' } });
  const blockedNeon = resolveModel();
  for (const role of Object.values(blockedNeon.roles)) {
    assert.equal(role.blocked, true);
    assert.equal(role.model, null);
  }
  assert.deepEqual(blockedNeon.crossFamily, {
    dualReview: null,
    builderVsLogicReview: null,
    builderVsGlobalReview: null,
    designVsVisualReview: null,
  });
  assert.deepEqual(blockedNeon.warnings, []);

  // Conflicting or invalid profile flags fail closed.
  assert.match(runFail(windows ? ['-AstraOnly', '-NeonOnly'] : ['--astra-only', '--neon-only']), /detail=conflicting_flags/);
  assert.match(runFail(windows ? ['-Profile', 'astra-only', '-NeonOnly'] : ['--profile', 'astra-only', '--neon-only']), /detail=conflicting_flags/);
  assert.match(runFail(windows ? ['-Profile', 'unknown'] : ['--profile', 'unknown']), /detail=invalid_profile/);
  set({ temporary: { profile: 'bad-profile' } });
  invalid();

  // Verify Bash resolve-models.sh parity on Windows when Git Bash is available.
  if (windows && bash) {
    const sh = join(root, 'skills/agent-teams/scripts/resolve-models.sh').replaceAll('\\', '/');
    writeFileSync(config, JSON.stringify({ roles: allAstra, temporary: { disabledModels: ['antigravity/gemini-helium'], expiresAt: '2000-01-01T00:00:00Z' } }));
    const shOut = JSON.parse(run(bash, ['--noprofile', '--norc', sh, '--json']));
    assert.deepEqual(shOut.warnings, staleAllAstra.warnings);
    assert.deepEqual(shOut.crossFamily, staleAllAstra.crossFamily);
    writeFileSync(config, JSON.stringify({}));
    const shNeon = JSON.parse(run(bash, ['--noprofile', '--norc', sh, '--profile', 'neon-only', '--json']));
    assert.equal(shNeon.roles.logic_reviewer.model, 'gemini-4-neon');
    assert.equal(shNeon.roles.logic_reviewer.modes.code_review_max.thought_level, 'xhigh');
    assert.deepEqual(shNeon.warnings, neon.warnings);
    assert.match(run(bash, ['--noprofile', '--norc', sh, '--profile', 'astra-only', '--profile', 'neon-only'], 1), /detail=conflicting_flags/);
    assert.match(run(bash, ['--noprofile', '--norc', sh, '--profile', 'bad', '--profile', 'neon-only'], 1), /detail=invalid_profile/);
  }
});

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
  assert.match(block, /delegate_task/);
  assert.match(block, /invoke_subagent/);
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

function auditSandbox(t, shell) {
  const { dir, bin, env, profile, run } = sandbox(t);
  const repo = join(dir, 'main repo');
  const managed = join(profile, '.t3', 'worktrees');
  const git = (cwd, ...args) => run('git', ['-C', cwd, ...args]).trim();
  run('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'config', 'user.name', 'Audit fixture');
  git(repo, 'config', 'user.email', 'audit@example.invalid');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, '.gitignore'), '.env\ntarget/\n');
  writeFileSync(join(repo, 'tracked'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  const initial = git(repo, 'rev-parse', 'HEAD');
  function add(name, branch = 't3/' + name, parent = managed, start = 'main') {
    const target = join(parent, name);
    const checkout = branch ? ['-b', branch] : ['--detach'];
    git(repo, 'worktree', 'add', '-q', ...checkout, target, start);
    return target;
  }

  const cli = windows ? ['-RepoPath', '-BaseRef', '-BranchPrefix', '-PathPrefix', '-Json']
    : ['--repo', '--base-ref', '--branch-prefix', '--path-prefix', '--json'];
  const [repoFlag, baseFlag, branchFlag, pathFlag, json] = cli;
  const file = join(root, 'skills/agent-teams/scripts/audit-worktrees' + (windows ? '.ps1' : '.sh'));
  const launcher = windows ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file] : [file];
  function invoke({ cwd = dir, repoPath = repo, base = 'refs/heads/main', prefix = managed, branch,
    expected = 0, extra = {} } = {}) {
    const args = [...launcher, repoFlag, repoPath, json];
    if (base !== null) args.push(baseFlag);
    if (base) args.push(base);
    if (prefix !== null) args.push(pathFlag, prefix);
    if (branch) args.push(branchFlag, branch);
    const result = spawnSync(shell, args, {
      cwd, env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true, timeout: 60000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stdout + result.stderr);
    if (expected) {
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.trim());
      return result.stderr;
    }
    const records = JSON.parse(result.stdout);
    assert.ok(Array.isArray(records));
    for (const item of records) {
      assert.equal(item.baseRef, base);
      assert.equal(item.safeToRemoveCandidate, item.classification === 'safe_merged_candidate');
      assert.ok(item.reasons.length > 0);
    }
    return records;
  }
  function snapshot() {
    const files = new Map();
    function visit(directory) {
      for (const name of readdirSync(directory)) {
        const entry = join(directory, name);
        // pwsh writes its own startup cache under the isolated USERPROFILE.
        if (windows && entry === join(profile, 'AppData')) continue;
        const info = lstatSync(entry, { bigint: true });
        if (info.isDirectory()) visit(entry);
        else files.set(entry, [info.mtimeNs, info.mode, info.isSymbolicLink()
          ? realpathSync(entry) : createHash('sha256').update(readFileSync(entry)).digest('hex')]);
      }
    }
    visit(dir);
    return { files, refs: git(repo, 'show-ref'), registrations: git(repo, 'worktree', 'list', '--porcelain', '-z') };
  }
  return { dir, bin, profile, repo, managed, git, initial, add, invoke, snapshot };
}

for (const shell of windows ? ['pwsh', 'powershell.exe'] : ['bash']) {
  test(shell + ' audit-worktrees requires an exact, existing branch ref and keeps diagnostics off stdout', t => {
    const { invoke, snapshot } = auditSandbox(t, shell);
    const before = snapshot();
    for (const base of [null, '', 'HEAD', 'main', 'refs/heads/absent', 'refs/heads/main~0', 'refs/tags/main']) {
      invoke({ base, prefix: null, expected: 2 });
    }
    assert.deepEqual(snapshot(), before);
  });

  test(shell + ' audit-worktrees rejects symbolic and case aliases without excluding same-commit branches', t => {
    const { repo, git, add, invoke } = auditSandbox(t, shell);
    const topic = add('topic', 't3/Topic');
    add('peer');
    const base = 'refs/heads/t3/Topic';
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', base);
    invoke({ base: 'refs/remotes/origin/HEAD', expected: 2 });
    invoke({ base: 'refs/heads/t3/topic', expected: 2 });
    invoke({ base: 'refs/heads/T3/Topic', expected: 2 });
    invoke({ base: 'refs/heads/t3', expected: 2 });
    const rows = invoke({ base });
    assert.equal(rows.find(r => r.branch === base).classification, 'protected_unmanaged');
    assert.equal(rows.find(r => r.branch === 'refs/heads/t3/peer').classification, 'safe_merged_candidate');
    if (windows) {
      // The checkout's HEAD can itself use a different spelling on NTFS.
      git(topic, 'symbolic-ref', 'HEAD', 'refs/heads/t3/topic');
      const topicPath = realpathSync.native(topic);
      assert.equal(invoke({ base }).find(r => join(r.path) === topicPath).safeToRemoveCandidate, false);
    }
  });

  if (windows) {
    test(shell + ' audit-worktrees matches 8.3 inputs to long registered paths', t => {
      const { dir, add, invoke } = auditSandbox(t, shell);
      const short = execFileSync('cmd.exe', ['/d', '/u', '/c', 'for %I in (.) do @echo %~fsI'], {
        cwd: dir, windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf16le', timeout: 5000,
      }).trim();
      const long = realpathSync.native(dir);
      assert.equal(realpathSync.native(short), long);
      if (short.toLowerCase() === long.toLowerCase()) return t.skip('No 8.3 alias on this volume');

      const prefix = join(short, 'managed');
      const topic = add('topic', 't3/topic', prefix);
      const missing = add('missing', 't3/missing', prefix);
      const missingPath = realpathSync.native(missing);
      renameSync(missing, join(prefix, 'moved'));
      const rows = invoke({ repoPath: topic, prefix });
      const clean = rows.find(r => r.branch === 'refs/heads/t3/topic');
      assert.equal(join(clean.path), realpathSync.native(topic));
      assert.equal(clean.physicalPath, join(clean.path));
      assert.equal(clean.classification, 'safe_merged_candidate');
      const moved = rows.find(r => join(r.path) === missingPath);
      assert.equal(moved.physicalPath, null);
      assert.equal(moved.classification, 'protected_unknown');
    });

    test(shell + ' audit-worktrees protects a final sigma alias of a loose branch', t => {
      const { git, initial, add, invoke } = auditSandbox(t, shell);
      const topic = add('sigma', 't3/AΣ');
      const alias = 'refs/heads/t3/Aσ';
      git(topic, 'symbolic-ref', 'HEAD', alias);
      assert.equal(git(topic, 'rev-parse', 'HEAD'), initial);
      const row = invoke({ base: 'refs/heads/t3/AΣ' }).find(r => r.branch === alias);
      assert.equal(row.classification, 'protected_unknown');
      assert.equal(row.safeToRemoveCandidate, false);
    });

    test(shell + ' audit-worktrees recognizes mixed-case admin locks', t => {
      const { git, add, invoke } = auditSandbox(t, shell);
      const locks = [['head.lock', 'HEAD.lock'], ['index.LOCK', 'index.lock']];
      for (const [name] of locks) {
        const dir = add(name.replace('.', '-'));
        writeFileSync(join(git(dir, 'rev-parse', '--absolute-git-dir'), name), '');
      }
      const rows = invoke();
      for (const [name, marker] of locks) {
        const row = rows.find(r => r.branch === 'refs/heads/t3/' + name.replace('.', '-'));
        assert.equal(row.classification, 'protected_locked_or_active', name);
        assert.ok(row.reasons.includes(marker), name);
      }
    });
  }

  test(shell + ' audit-worktrees suppresses global Trace2 file and directory targets', t => {
    const { dir, profile, repo, git, add, invoke } = auditSandbox(t, shell);
    add('clean');
    const traces = join(dir, 'traces');
    mkdirSync(traces);
    for (const [target, name] of [['normal', 'normal.log'], ['perf', 'perf.log'], ['event', '']]) {
      git(repo, 'config', '--file', join(profile, '.gitconfig'), 'trace2.' + target + 'Target',
        join(traces, name).replaceAll('\\', '/'));
    }
    git(repo, 'rev-parse', 'HEAD');
    const traceFiles = () => readdirSync(traces).sort().map(file => [file, read(join(traces, file))]);
    const before = traceFiles();
    assert.ok(before.length >= 3, 'control Git command must write all three traces');
    assert.ok(invoke().some(row => row.safeToRemoveCandidate));
    assert.deepEqual(traceFiles(), before);
  });

  test(shell + ' audit-worktrees protects clean worktrees with in-progress operations or locks', t => {
    const { git, initial, add, invoke, snapshot } = auditSandbox(t, shell);
    const markers = ['MERGE_HEAD', 'MERGE_AUTOSTASH', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG',
      'sequencer', 'rebase-apply', 'rebase-merge', 'index.lock', 'HEAD.lock'];
    for (const marker of markers) {
      const dir = add(marker.replace('.', '-'));
      const target = join(git(dir, 'rev-parse', '--absolute-git-dir'), marker);
      if (['sequencer', 'rebase-apply', 'rebase-merge'].includes(marker)) mkdirSync(target);
      else writeFileSync(target, initial + '\n');
      if (marker === 'MERGE_HEAD') assert.equal(git(dir, 'status', '--porcelain'), '');
    }
    const before = snapshot();
    const rows = invoke();
    for (const marker of markers) {
      const row = rows.find(r => r.branch === 'refs/heads/t3/' + marker.replace('.', '-'));
      assert.equal(row.classification, 'protected_locked_or_active', marker);
      assert.ok(row.reasons.join(' ').includes(marker), marker);
    }
    assert.deepEqual(snapshot(), before);
  });

  test(shell + ' audit-worktrees protects same-size edits with restored whole-second mtime under relaxed stat settings', t => {
    const { repo, git, add, invoke, snapshot } = auditSandbox(t, shell);
    git(repo, 'config', 'extensions.worktreeConfig', 'true');
    git(add('minimal'), 'config', '--worktree', 'core.checkStat', 'minimal');
    git(add('ctime'), 'config', '--worktree', 'core.trustctime', 'false');
    add('strict');
    const dir = add('stale');
    const file = join(dir, 'tracked');
    git(dir, 'config', '--worktree', 'core.checkStat', 'minimal');
    git(dir, 'config', '--worktree', 'core.trustctime', 'false');
    utimesSync(file, 10000, 10000);
    git(dir, 'update-index', '--refresh');
    writeFileSync(file, 'edit\n');
    utimesSync(file, 10000, 10000);
    assert.equal(git(dir, 'status', '--porcelain'), '', 'control Git status must miss the edit');
    const before = snapshot();
    const rows = invoke();
    const match = name => rows.find(r => r.branch === 'refs/heads/t3/' + name);
    assert.equal(match('minimal').classification, 'protected_unknown');
    assert.equal(match('ctime').classification, 'protected_unknown');
    assert.equal(match('strict').classification, 'safe_merged_candidate');
    const row = match('stale');
    assert.ok(['protected_dirty', 'protected_unknown'].includes(row.classification), JSON.stringify(row));
    assert.deepEqual(snapshot(), before);
  });

  if (windows) {
    test(shell + ' audit-worktrees preserves embedded quotes and trailing backslashes in spaced paths', t => {
      const { add, invoke, managed } = auditSandbox(t, shell);
      add('topic');
      const paths = { repoPath: '.\\main repo\\', prefix: managed + '\\' };
      assert.ok(invoke(paths).some(row => row.safeToRemoveCandidate));
      const rows = invoke({ ...paths, branch: 't3/"topic"' });
      assert.equal(rows.find(r => r.branch === 'refs/heads/t3/topic').classification, 'protected_unmanaged');
      assert.match(invoke({ ...paths, base: 'refs/heads/"main"', expected: 2 }), /-BaseRef|--base-ref/);
    });
  }

  test(shell + ' audit-worktrees protects local state and checks ancestry against the trusted ref without writes', t => {
    const { repo, managed, git, initial, add, invoke, snapshot } = auditSandbox(t, shell);
    const expected = new Map();
    function fixture(name, state, ...args) {
      const target = add(name, ...args);
      // Capture Git's long registered path before a fixture is moved or replaced by a link.
      expected.set(realpathSync.native(target), state);
      return target;
    }
    expected.set(realpathSync.native(repo), 'protected_locked_or_active');
    fixture('ancestor', 'safe_merged_candidate');
    const patch = fixture('patch', 'patch_equivalent_candidate');
    writeFileSync(join(patch, 'patch'), 'cherry-pick me\n');
    git(patch, 'add', 'patch');
    git(patch, 'commit', '-qm', 'patch');
    git(repo, 'commit', '--allow-empty', '-qm', 'different parent');
    git(repo, 'cherry-pick', 't3/patch');
    const baseOid = git(repo, 'rev-parse', 'main');
    const merge = git(repo, 'commit-tree', 'main^{tree}', '-p', baseOid, '-p', initial, '-m', 'merge only');
    assert.equal(git(repo, 'cherry', baseOid, merge), '');
    fixture('merge-only', 'protected_unmerged', 't3/merge-only', managed, merge);
    git(repo, 'update-ref', 'refs/remotes/origin/main', baseOid);
    fixture('clean space', 'safe_merged_candidate', 't3/empty');
    const foreign = fixture('pending', 'protected_unmerged');
    writeFileSync(join(foreign, 'tracked'), 'pending\n');
    git(foreign, 'commit', '-qam', 'pending');
    git(repo, 'switch', '-qc', 'temporary', 't3/pending');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), git(foreign, 'rev-parse', 'HEAD'));
    const ignored = fixture('ignored', 'protected_ignored');
    writeFileSync(join(ignored, '.env'), 'keep me\n');
    const ignoredFolder = fixture('generated', 'protected_ignored');
    mkdirSync(join(ignoredFolder, 'target'));
    writeFileSync(join(ignoredFolder, 'target', 'generated'), 'local build\n');
    for (const kind of ['staged', 'unstaged', 'untracked']) {
      const dirty = fixture(kind, 'protected_dirty');
      writeFileSync(join(dirty, kind === 'untracked' ? 'new' : 'tracked'), 'edit\n');
      if (kind === 'staged') git(dirty, 'add', 'tracked');
    }
    for (const flag of ['assume-unchanged', 'skip-worktree']) {
      const hidden = fixture(flag, 'protected_index_flags');
      git(hidden, 'update-index', '--' + flag, 'tracked');
      writeFileSync(join(hidden, 'tracked'), 'hidden\n');
    }
    const locked = fixture('locked', 'protected_locked_or_active');
    const split = fixture('split', 'protected_unknown');
    git(split, 'update-index', '--split-index');
    const sharedIndex = git(split, 'rev-parse', '--path-format=absolute', '--shared-index-path');
    utimesSync(sharedIndex, 10000, 10000);
    git(repo, 'worktree', 'lock', locked);
    const busy = fixture('busy', 'protected_locked_or_active');
    git(repo, 'worktree', 'lock', '--reason', 'in use', busy);
    const active = fixture('active', 'protected_locked_or_active');
    const cwd = join(active, 'inside');
    mkdirSync(cwd);
    fixture('human', 'protected_unmanaged', 'human/topic');
    fixture('detached', 'protected_unmanaged', null);
    fixture('boundary', 'protected_unmanaged', 't3/boundary', managed + '-extra');
    const modules = fixture('modules', 'protected_submodule');
    writeFileSync(join(modules, '.gitmodules'), '');
    git(modules, 'add', '.gitmodules');
    git(modules, 'commit', '-qm', 'modules');
    const link = fixture('gitlink', 'protected_submodule');
    mkdirSync(join(link, 'nested'));
    git(link, 'update-index', '--add', '--cacheinfo', '160000,' + initial + ',nested');
    git(link, 'commit', '-qm', 'gitlink');
    const initialized = fixture('initialized', 'protected_submodule');
    const nested = join(initialized, 'nested');
    git(initialized, 'clone', '-q', '--no-local', repo, nested);
    git(initialized, 'add', 'nested');
    git(initialized, 'commit', '-qm', 'nested repository');
    git(nested, 'update-index', '--split-index');
    utimesSync(git(nested, 'rev-parse', '--path-format=absolute', '--shared-index-path'), 10000, 10000);
    const broken = fixture('broken', 'protected_unknown');
    rmSync(join(broken, '.git')); // Git for Windows creates a hidden file.
    writeFileSync(join(broken, '.git'), 'gitdir: missing\n');
    const missing = fixture('missing', 'protected_unknown');
    const missingPath = realpathSync.native(missing);
    renameSync(missing, join(managed, 'unregistered'));
    const linked = fixture('linked', 'protected_unknown');
    const relocated = join(managed, 'relocated');
    renameSync(linked, relocated);
    symlinkSync(relocated, linked, windows ? 'junction' : 'dir');
    const extra = {};
    for (const name of ['DIR', 'WORK_TREE', 'INDEX_FILE', 'OBJECT_DIRECTORY',
      'ALTERNATE_OBJECT_DIRECTORIES', 'COMMON_DIR', 'NAMESPACE', 'SUPER_PREFIX']) {
      extra['GIT_' + name] = join(repo, 'bogus');
    }
    const before = snapshot();
    const records = invoke({ cwd, extra });
    assert.deepEqual(snapshot(), before);
    assert.equal(read(join(ignored, '.env')), 'keep me\n');
    assert.equal(records.length, expected.size);
    for (const item of records) {
      const target = join(item.path);
      assert.equal(item.classification, expected.get(target), JSON.stringify(item));
      assert.equal(item.baseOid, baseOid);
      assert.equal(item.physicalPath, target === missingPath ? null : realpathSync.native(target));
      expected.delete(target);
    }
    const match = branch => records.find(item => item.branch === 'refs/heads/t3/' + branch);
    assert.equal(match('empty').tipOid, baseOid);
    assert.equal(match('ancestor').tipOid, initial);
    assert.match(match('split').reasons.join(' '), /split index/);
    assert.match(match('patch').reasons.join(' '), /whitespace.*line numbers.*manually/i);
  });

  test(shell + ' audit-worktrees supports remote refs, physical path boundaries and custom branch prefixes', t => {
    const { dir, repo, git, add, invoke, snapshot } = auditSandbox(t, shell);
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const team = add('team', 'team/topic');
    add('topic', 't3/topic');
    const custom = join(dir, 'custom root');
    add('other', 'team/other', custom);
    const alias = join(dir, 'alias');
    symlinkSync(team, alias, windows ? 'junction' : 'dir');
    const before = snapshot();
    const defaults = invoke({ prefix: null, base: 'refs/remotes/origin/main' });
    assert.equal(defaults.find(r => r.branch === 'refs/heads/t3/topic').classification, 'safe_merged_candidate');
    const scoped = invoke({ branch: 'team/', prefix: custom });
    assert.equal(scoped.find(r => r.branch === 'refs/heads/team/topic').classification, 'protected_unmanaged');
    assert.equal(scoped.find(r => r.branch === 'refs/heads/team/other').classification, 'safe_merged_candidate');
    const active = invoke({ branch: 'team/', cwd: alias });
    assert.equal(active.find(r => r.branch === 'refs/heads/team/topic').classification, 'protected_locked_or_active');
    const base = invoke({ base: 'refs/heads/t3/topic' });
    assert.equal(base.find(r => r.branch === r.baseRef).classification, 'protected_unmanaged');
    assert.deepEqual(snapshot(), before);
  });
}

if (!windows) {
  test('audit-worktrees fails closed on failed Git checks and truncated output', t => {
    const { bin, git, add, invoke, snapshot } = auditSandbox(t, 'bash');
    add('candidate');
    const pending = add('pending');
    git(pending, 'commit', '--allow-empty', '-qm', 'unmerged');
    // Wrapping Git only inside this sandbox lets us simulate incomplete reads.
    writeFileSync(join(bin, 'git'), [
      '#!/usr/bin/env bash',
      'export PATH="${PATH#*:}"',
      'case "$AUDIT_FAULT:$*" in',
      '  status:*" status "*) printf "!! .env"; exit 0 ;;',
      '  index:*" ls-files --stage "*) exit 1 ;;',
      '  merge:*" merge-base "*) exit 128 ;;',
      '  cherry:*" cherry "*) exit 1 ;;',
      '  listing:*" worktree list "*) git "$@" | node -e \'process.stdout.write(require("fs").readFileSync(0).subarray(0, -1))\'; exit $? ;;',
      'esac',
      'exec git "$@"',
      '',
    ].join('\n'), { mode: 0o755 });
    const before = snapshot();
    for (const fault of ['status', 'index', 'merge', 'cherry', 'listing']) {
      const records = invoke({ extra: { AUDIT_FAULT: fault } });
      const row = records.find(item => item.branch === 'refs/heads/t3/pending');
      assert.equal(row.classification, 'protected_unknown', fault + ' ' + JSON.stringify(row));
      if (fault !== 'cherry') assert.ok(!records.some(item => item.safeToRemoveCandidate), fault);
    }
    assert.deepEqual(snapshot(), before);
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
  function ensure(args, expected, target = repo) {
    return script('skills/agent-teams/scripts/ensure-codegraph',
      [windows ? '-RepoPath' : '--repo', target, ...args], expected);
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

test('nested read-only preflight locates the root index with one Git lookup', t => {
  const { repo, ensure, index, db, env, bin } = project(t);
  const nested = join(repo, 'nested dir');
  mkdirSync(nested);
  mkdirSync(index);
  writeFileSync(db, 'test db');
  env.GIT_TRACE2_EVENT = join(bin, 'trace.json');
  assert.match(ensure([readonly, dry], 0, nested), /action=readonly .* exclude=skipped/);
  const events = read(env.GIT_TRACE2_EVENT).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.filter(e => e.event === 'start' && e.argv.includes('rev-parse')).length, 1);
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

test('ensure-codegraph retries sync on file lock contention and reports sync_locked when exhausted', t => {
  const { ensure, index, db, shim, env, bin } = project(t);
  shim();
  mkdirSync(index);
  writeFileSync(db, 'test db');
  const counter = join(bin, 'attempts.txt');
  env.TEST_COUNTER = counter;
  env.CODEGRAPH_SYNC_RETRY_MS = '10';
  writeFileSync(env.TEST_PROGRAM, `
    const fs = require('node:fs');
    const [stage] = process.argv.slice(2);
    if (stage === 'sync') {
      const n = (fs.existsSync(process.env.TEST_COUNTER) ? Number(fs.readFileSync(process.env.TEST_COUNTER, 'utf8')) : 0) + 1;
      fs.writeFileSync(process.env.TEST_COUNTER, String(n));
      const failUntil = Number(process.env.TEST_LOCK_UNTIL || '0');
      if (n <= failUntil) {
        console.error('Failed to sync: Sync could not acquire the file lock; retry when the index is available.');
        process.exitCode = 1;
      }
    } else if (stage === 'status') {
      console.log('Files: 12');
    }
  `);

  env.TEST_LOCK_UNTIL = '2';
  assert.match(ensure([sync]), /CODEGRAPH=ready action=sync /);
  assert.equal(Number(read(counter)), 3);

  rmSync(counter);
  env.TEST_LOCK_UNTIL = '5';
  assert.match(ensure([sync]), /CODEGRAPH=unavailable reason=sync_locked exit=1 /);
  assert.equal(Number(read(counter)), 3);

  // Non-lock sync failures fail fast in 1 attempt with reason=sync_failed.
  rmSync(counter);
  writeFileSync(env.TEST_PROGRAM, `
    const fs = require('node:fs');
    const [stage] = process.argv.slice(2);
    if (stage === 'sync') {
      const n = (fs.existsSync(process.env.TEST_COUNTER) ? Number(fs.readFileSync(process.env.TEST_COUNTER, 'utf8')) : 0) + 1;
      fs.writeFileSync(process.env.TEST_COUNTER, String(n));
      console.error('unexpected database schema error');
      process.exitCode = 1;
    }
  `);
  assert.match(ensure([sync]), /CODEGRAPH=unavailable reason=sync_failed exit=1 /);
  assert.equal(Number(read(counter)), 1);
});
