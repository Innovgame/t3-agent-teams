#!/usr/bin/env bash
':' //; unset T3_AUDIT_WORKTREES_PAYLOAD; NODE_DISABLE_COMPILE_CACHE=1 NODE_V8_COVERAGE='' NODE_OPTIONS='' exec node -- "$0" "$@"
':' //; : <<'// END NODE'
/*
# Usage: audit-worktrees.sh [--repo PATH] --base-ref REF [--branch-prefix PREFIX] [--path-prefix DIR] [--json]
Both launchers run this file as CommonJS. The two ':' lines are JS strings
followed by comments. Bash execs Node, and bash -n skips the JS as a here-doc.
*/
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { spawnSync } = require('node:child_process');

const payload = process.env.T3_AUDIT_WORKTREES_PAYLOAD;
delete process.env.T3_AUDIT_WORKTREES_PAYLOAD;
const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const gitFlags = ['--no-optional-locks', '--no-replace-objects',
  '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
  '-c', 'core.checkStat=default', '-c', 'core.trustctime=true',
  '-c', 'trace2.normalTarget=', '-c', 'trace2.eventTarget=', '-c', 'trace2.perfTarget=',
  '-c', 'submodule.recurse=false'];
// Use a fresh environment for every Git subprocess. Also discard inherited
// config overrides, trace destinations, object redirects and namespace settings.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^GIT_/i.test(name) || /^GIT_CONFIG_NOSYSTEM$/i.test(name)));
Object.assign(env, {
  GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
  GIT_TRACE: '0', GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0',
  GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C',
});

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function options(args) {
  const opt = { repo: '.', branchPrefix: 't3/', json: false };
  const keys = new Map([['--repo', 'repo'], ['--base-ref', 'baseRef'],
    ['--branch-prefix', 'branchPrefix'], ['--path-prefix', 'pathPrefix']]);
  for (let i = 0; i < args.length; ++i) {
    const flag = args[i];
    if (flag === '--json') { opt.json = true; continue; }
    const key = keys.get(flag);
    check(key && args[i + 1] && !args[i + 1].startsWith('--'), 'Invalid option or missing value: ' + flag);
    opt[key] = args[++i];
  }
  check(/^refs\/(?:heads|remotes)\/.+$/.test(opt.baseRef),
    'Supply a full -BaseRef / --base-ref under refs/heads/ or refs/remotes/');
  opt.pathPrefix ??= path.join(homedir(), '.t3', 'worktrees');
  return opt;
}

function git(dir, args, flags = [], allowExitOne = false) {
  const command = args[0];
  const result = spawnSync('git', [...gitFlags, ...flags, '-C', dir, ...args], {
    env, timeout: 30000, killSignal: 'SIGKILL', windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(command + ': ' + result.error.message);
  const err = utf8.decode(result.stderr).trim();
  check(!err && (result.status === 0 || (allowExitOne && result.status === 1)),
    command + ' exited ' + result.status + (err ? ': ' + err : ''));
  if (result.status === 1) {
    check(!result.stdout.length, 'Unexpected ' + command + ' output');
    return null;
  }
  return utf8.decode(result.stdout);
}

function lines(text, count) {
  check(text.endsWith('\n') && !text.includes('\0'), 'Incomplete Git line output');
  const values = text.slice(0, -1).split('\n');
  check(values.length === count && values.every(Boolean), 'Unexpected Git line count');
  return values;
}

function fields(text) {
  if (!text) return [];
  check(text.endsWith('\0'), 'Incomplete NUL-delimited Git output');
  return text.slice(0, -1).split('\0');
}

function readExactRef(repo, ref) {
  // A loose ref lookup can accept a case alias. Require the stored spelling
  // and exactly one row, since for-each-ref also matches directory prefixes.
  const row = git(repo, ['for-each-ref', '--format=%(refname)%00%(objectname)', '--', ref]);
  const prefix = ref + '\0';
  check(row.startsWith(prefix), 'Expected an exact branch ref');
  const [oid] = lines(row.slice(prefix.length), 1);
  check(oidPattern.test(oid), 'Invalid branch object ID');
  return oid;
}

function readBase({ repo, baseRef }) {
  try {
    check(git(repo, ['symbolic-ref', '-q', baseRef], [], true) === null, 'Symbolic refs are not allowed');
    const oid = readExactRef(repo, baseRef);
    check(git(repo, ['cat-file', '-t', oid]) === 'commit\n',
      'Base ref must resolve to a single commit');
    return oid;
  } catch (error) {
    throw new Error('Invalid -BaseRef / --base-ref: ' + error.message);
  }
}

// On old Git, stop before reading objects from any promisor repository.
// Disable external clean/process drivers (including LFS) before running status.
function readConfig(dir) {
  const keys = fields(git(dir, ['config', '--null', '--list', '--name-only']));
  check(keys.includes('core.fsmonitor') && keys.includes('core.untrackedcache'), 'Incomplete Git configuration');
  const filters = new Set();
  for (const key of keys) {
    if (/^(extensions\.partialclone|remote\..+\.(promisor|partialclonefilter))$/i.test(key)) {
      check(gitFlags.includes('--no-lazy-fetch'), 'Partial clone requires Git with --no-lazy-fetch');
    }
    const match = /^(filter\..+)\.(process|clean|required)$/is.exec(key);
    if (match) filters.add(match[1]);
  }
  const flags = [];
  for (const filter of filters) {
    flags.push('-c', filter + '.process=', '-c', filter + '.clean=', '-c', filter + '.required=false');
  }
  return flags;
}

// Our -c overrides are last. The preceding values describe the policy under
// which Git may have trusted stale index metadata before this audit.
function verifyStatConfig(dir) {
  const stat = fields(git(dir, ['config', '--null', '--get-all', 'core.checkStat']));
  const ctime = fields(git(dir, ['config', '--null', '--type=bool', '--get-all', 'core.trustctime']));
  check(stat.at(-1) === 'default' && ctime.at(-1) === 'true', 'Incomplete stat configuration');
  check(stat.at(-2)?.toLowerCase() !== 'minimal' && ctime.at(-2) !== 'false',
    'core.checkStat=minimal or core.trustctime=false may hide same-size edits');
}

function parseWorktrees(text) {
  const complete = text.endsWith('\0\0');
  return text.replace(/\0+$/, '').split('\0\0').map(block => {
    const [first, ...rest] = block.split('\0');
    check(first.startsWith('worktree ') && first.length > 9, 'Missing worktree path');
    const entry = { path: first.slice(9), branch: null, tipOid: null, invalid: !complete };
    const seen = new Set();
    for (const field of rest) {
      const [key] = field.split(' ', 1);
      const value = field.slice(key.length + 1);
      if (seen.has(key)) entry.invalid = true;
      seen.add(key);
      if (key === 'HEAD' && oidPattern.test(value)) entry.tipOid = value;
      else if (key === 'branch' && value.startsWith('refs/heads/')) entry.branch = value;
      else if (key === 'locked' || key === 'prunable') entry[key] = value || true;
      else if (field === 'bare' || field === 'detached') entry[key] = true;
      else entry.invalid = true;
    }
    if (!entry.tipOid || Boolean(entry.branch) === Boolean(entry.detached)) entry.invalid = true;
    return entry;
  });
}

function same(a, b) {
  return path.relative(a, b) === '';
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function physical(dir) {
  check(path.isAbsolute(dir) && fs.statSync(dir).isDirectory(), 'Expected an absolute directory');
  // Native realpath uses the final path by handle on Windows (including 8.3 names).
  return fs.realpathSync.native(dir);
}

function checkLinks(dir) {
  for (let current = dir; ; current = path.dirname(current)) {
    check(!fs.lstatSync(current).isSymbolicLink(), 'Symbolic link or junction in registered path');
    if (current === path.dirname(current)) break;
  }
}

const operationMarkers = ['MERGE_HEAD', 'MERGE_AUTOSTASH', 'CHERRY_PICK_HEAD', 'REVERT_HEAD',
  'BISECT_LOG', 'sequencer', 'rebase-apply', 'rebase-merge', 'index.lock', 'HEAD.lock'];

function verifyCheckout(record, common) {
  const dir = record.physicalPath;
  const dotGit = path.join(dir, '.git');
  check(fs.lstatSync(dotGit).isFile(), 'Missing or unexpected .git file');
  const [shared, top, admin, head] = lines(git(dir, ['rev-parse', '--path-format=absolute',
    '--git-common-dir', '--show-toplevel', '--absolute-git-dir', '--verify', 'HEAD']), 4);
  check(same(common, physical(shared)) && same(dir, physical(top)) &&
    same(path.join(common, 'worktrees'), path.dirname(physical(admin))), 'Mismatched worktree registration');
  check(head === record.tipOid, 'Unexpected HEAD');
  const [backlink] = lines(fs.readFileSync(path.join(admin, 'gitdir'), 'utf8'), 1);
  check(same(fs.realpathSync.native(path.resolve(admin, backlink)), dotGit), 'Mismatched worktree backlink');
  if (record.branch) {
    check(git(dir, ['symbolic-ref', 'HEAD']) === record.branch + '\n', 'Branch changed during audit');
  }
  const operations = operationMarkers.filter(marker => {
    try {
      fs.lstatSync(path.join(admin, marker));
      return true;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
      throw error;
    }
  });
  if (operations.length) return operations;
  // Reading a split index refreshes sharedindex.* mtimes even with optional
  // locks disabled. Do not ask Git to open it, including via a submodule.
  check(!fs.readdirSync(admin).some(name => /^sharedindex\./i.test(name)),
    'Possible split index: Git reads can refresh shared index timestamps');
  return operations;
}

function inspectFiles(dir, flags) {
  const tags = fields(git(dir, ['ls-files', '-v', '-z']));
  const stage = fields(git(dir, ['ls-files', '--stage', '-z']));
  check(tags.length === stage.length, 'Inconsistent index listings');
  let hidden = false, submodule = false;
  const nested = [];
  for (let i = 0; i < stage.length; ++i) {
    const match = /^([0-7]{6}) ([0-9a-f]+) [0-3]\t(.+)$/s.exec(stage[i]);
    check(match && oidPattern.test(match[2]) && /^[HSMRCKU?] /i.test(tags[i]) &&
      tags[i].slice(2) === match[3], 'Malformed or inconsistent index entry');
    if (/^[a-zS]/.test(tags[i])) hidden = true;
    if (match[1] === '160000') {
      submodule = true;
      // Avoid entering a second repository with independent filters and index.
      if (fs.lstatSync(path.join(dir, match[3], '.git'), { throwIfNoEntry: false })) {
        nested.push(':(top,exclude,literal)' + match[3]);
      }
    }
  }
  if (fs.lstatSync(path.join(dir, '.gitmodules'), { throwIfNoEntry: false })) submodule = true;
  const status = fields(git(dir, ['status', '--porcelain=v1', '-z', '--ignored=matching',
    '--untracked-files=all', '--ignore-submodules=none', '--', ...nested], flags));
  let dirty = false, ignored = false;
  for (let i = 0; i < status.length; ++i) {
    const item = status[i];
    check(/^(?:!!|\?\?|[ MADRCUT]{2}) .+/s.test(item), 'Malformed status entry');
    if (item.startsWith('!!')) ignored = true;
    else dirty = true;
    if (/[RC]/.test(item.slice(0, 2))) check(status[++i], 'Missing rename source');
  }
  const risks = [];
  if (dirty) risks.push(['protected_dirty', 'Tracked, untracked or unmerged changes']);
  if (ignored) risks.push(['protected_ignored', 'Ignored files or directories may contain local data or build artifacts']);
  if (hidden) risks.push(['protected_index_flags', 'assume-unchanged or skip-worktree may hide edits']);
  if (submodule) risks.push(['protected_submodule', nested.length
    ? 'Initialized gitlink, nested repository contents excluded from the single-repo audit'
    : 'Gitlink or .gitmodules present']);
  return risks;
}

function history(record) {
  const { physicalPath: dir, tipOid, baseOid } = record;
  const ancestor = git(dir, ['merge-base', '--is-ancestor', tipOid, baseOid], [], true);
  if (ancestor !== null) {
    check(ancestor === '', 'Unexpected merge-base output');
    return ['safe_merged_candidate', 'Tip is an ancestor of the trusted base. Review before removal.'];
  }
  const output = git(dir, ['cherry', baseOid, tipOid]);
  if (output) {
    check(output.endsWith('\n'), 'Incomplete cherry output');
    const changes = output.slice(0, -1).split('\n');
    check(changes.every(line => /^[+-] /.test(line) && oidPattern.test(line.slice(2))), 'Malformed cherry output');
    if (changes.every(line => line.startsWith('- '))) {
      return ['patch_equivalent_candidate',
        'git cherry ignores whitespace and line numbers. Review manually. Never auto-delete a branch.'];
    }
  }
  return ['protected_unmerged', 'Tip is outside the trusted base and patch equivalence was not established'];
}

function classify(entry, index, context) {
  const { cwd, root, common, main, baseRef, baseOid, branchPrefix } = context;
  const record = { path: entry.path, physicalPath: null, branch: entry.branch,
    tipOid: entry.tipOid, baseRef, baseOid, classification: 'protected_unknown',
    reasons: [], safeToRemoveCandidate: false };
  function report(classification, ...reasons) {
    return { ...record, classification, reasons, safeToRemoveCandidate: classification === 'safe_merged_candidate' };
  }
  const active = [];
  if (!index) active.push('Primary worktree');
  if (entry.locked) active.push(entry.locked === true ? 'Locked' : 'Locked: ' + entry.locked);
  if (inside(entry.path, process.cwd()) || (process.env.PWD && inside(entry.path, process.env.PWD))) {
    active.push('Contains current directory');
  }
  try {
    const dir = record.physicalPath = physical(entry.path);
    if (index && main && same(dir, main)) active.push('Primary worktree alias');
    if (inside(dir, cwd) && !active.includes('Contains current directory')) active.push('Contains current directory');
    if (active.length) return report('protected_locked_or_active', ...active);
    check(!entry.invalid && !entry.bare && !entry.prunable, 'Incomplete, bare or prunable registration');
    check(main && common, 'Cannot identify primary checkout and common Git directory');
    checkLinks(entry.path);
    const flags = readConfig(dir);
    const operations = verifyCheckout(record, common);
    if (operations.length) return report('protected_locked_or_active', ...operations);
    if (entry.detached || entry.branch === baseRef || !entry.branch.startsWith('refs/heads/' + branchPrefix)) {
      return report('protected_unmanaged', 'Detached, integration branch or outside branch prefix');
    }
    if (!root || same(root, dir) || !inside(root, dir)) {
      return report('protected_unmanaged', 'Outside managed directory');
    }
    check(readExactRef(dir, entry.branch) === entry.tipOid, 'Branch tip changed during audit');
    // Even distinct packed refs can collide as loose refs on Windows (e.g. AΣ and Aσ).
    if (process.platform === 'win32' && entry.branch.toUpperCase() === baseRef.toUpperCase()) {
      return report('protected_unmanaged', 'Possible integration branch alias');
    }
    const risks = inspectFiles(dir, flags);
    if (risks.length) return report(risks[0][0], ...risks.map(([, reason]) => reason));
    verifyStatConfig(dir);
    return report(...history(record));
  } catch (error) {
    if (active.length) return report('protected_locked_or_active', ...active, error.message);
    return report('protected_unknown', error.message);
  }
}

function audit(opt) {
  const { repo } = opt;
  const help = git(repo, ['-h']);
  check(help.includes('usage: git'), 'Cannot determine Git features');
  if (help.includes('--no-lazy-fetch')) gitFlags.push('--no-lazy-fetch');
  readConfig(repo);
  const baseOid = readBase(opt);
  const listing = git(repo, ['worktree', 'list', '--porcelain', '-z']);
  const entries = parseWorktrees(listing);
  const context = { ...opt, baseOid, cwd: physical(process.cwd()) };
  const root = path.resolve(opt.pathPrefix);
  if (fs.lstatSync(root, { throwIfNoEntry: false })) context.root = physical(root);
  try {
    context.main = physical(entries[0].path);
    context.common = physical(lines(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 1)[0]);
  } catch (error) {
    console.error(error.message);
  }
  const records = entries.map((entry, index) => classify(entry, index, context));
  // Invalidate candidates if registrations, locks or base changed during the scan.
  try {
    check(readBase(opt) === baseOid && git(repo, ['worktree', 'list', '--porcelain', '-z']) === listing,
      'Base or worktree list changed during audit');
  } catch (error) {
    for (const row of records) {
      if (row.classification === 'protected_locked_or_active') continue;
      row.classification = 'protected_unknown';
      row.safeToRemoveCandidate = false;
      row.reasons = [error.message];
    }
  }
  return records;
}

try {
  const opt = options(payload === undefined ? process.argv.slice(2) : JSON.parse(payload));
  const results = audit(opt);
  if (opt.json) console.log(JSON.stringify(results));
  else for (const row of results) console.log(row.classification, JSON.stringify(row.path), row.reasons.join(' | '));
} catch (error) {
  console.error('audit-worktrees: ' + error.message);
  process.exitCode = 2;
}
// END NODE
