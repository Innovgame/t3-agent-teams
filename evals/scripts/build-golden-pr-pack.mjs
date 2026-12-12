import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { loadBench } from './score-review-bench.mjs';

const defaults = [
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '*.lock', '*.png', '*.jpg', '*.jpeg',
  '*.webp', '*.ico', '*.wasm', '*.bin', '*.pdf', '*.map', '*.gif', '*.svg', '*.zip',
];
const extensions = new Set((
  'js mjs cjs jsx ts mts cts tsx vue svelte astro css scss sass less html htm py pyi rb rs go java kt kts ' +
  'scala groovy swift m mm c h cc hh cpp hpp cxx hxx cs fs vb php pl lua dart ex exs erl hs clj sql sh bash ' +
  'zsh ps1 bat cmd r proto graphql glsl wgsl hlsl cu zig sol wat tf xml yaml yml toml json'
).split(' '));
function isCode(file) {
  if (/(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|.*\.lock\.\w+)$/i.test(file)) return false;
  return /(?:^|\/)(?:Dockerfile|Makefile|CMakeLists\.txt)$/i.test(file)
    || (file.includes('.') && extensions.has(file.split('.').pop().toLowerCase()));
}
const json = data => JSON.stringify(data, null, 2) + '\n';
const lf = text => text.replace(/\r\n?/g, '\n');
const mkdir = dir => mkdirSync(dir, { recursive: true });
const options = {
  encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true,
  env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
};
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete options.env[key];

function gitArgs(repo, ...args) {
  return ['-C', repo, '--no-pager', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false',
    '-c', 'color.ui=false', ...args];
}

function git(repo, ...args) {
  return execFileSync('git', gitArgs(repo, ...args), { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
}

function ancestor(repo, from, to) {
  const result = spawnSync('git', gitArgs(repo, 'merge-base', '--is-ancestor', from, to), options);
  if (result.status === 0 || result.status === 1) return result.status === 0;
  throw result.error ?? new Error(result.stderr);
}

function scan(repo, limit) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Expected positive --limit');
  const log = git(repo, 'log', '--no-merges', '--topo-order', '-n', String(limit), '--no-renames',
    '--name-only', '-z', '--format=%x00%H%x00%P%x00%cs%x00%s%x00%B');
  const commits = log.slice(1).split(/\0\0(?=[a-f0-9]{40,64}\0)/).filter(Boolean).map(record => {
    const [sha, parent, date, subject, message, ...names] = record.split('\0');
    const files = names.map(name => name.replace(/^\n/, '')).filter(isCode);
    return { sha, parent, date, subject, files, repair: /\b(?:fix(?:es|ed|ing)?|hotfix|revert(?:ed)?|bugs?)\b/i.test(message) };
  });
  const candidates = [];
  for (const [i, fix] of commits.entries()) {
    if (!fix.repair || !fix.files.length) continue;
    const touched = new Set(fix.files);
    for (const head of commits.slice(i + 1)) {
      if (head.repair || !head.parent) continue;
      const overlapFiles = head.files.filter(file => touched.has(file));
      if (!overlapFiles.length || !ancestor(repo, head.sha, fix.sha)) continue;
      candidates.push({
        fixSha: fix.sha, fixDate: fix.date, fixSubject: fix.subject, candidateHeadSha: head.sha,
        candidateSubject: head.subject, overlapFiles, base: head.parent,
      });
      break;
    }
  }
  const cases = candidates.map(({ base, candidateHeadSha, fixSha, candidateSubject }, i) => {
    const n = String(i + 1).padStart(2, '0');
    return { id: 'G' + n + '-pr', blindId: 'B' + n, base, head: candidateHeadSha, fix: fixSha, title: candidateSubject };
  });
  return { repo, scanned: commits.length, candidates, manifest: { cases } };
}

function scanTable({ scanned, candidates }) {
  const cell = value => value.replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');
  return [
    '# Golden-PR · ' + candidates.length + ' candidates / ' + scanned + ' commits', '',
    '| fixSha | fixDate | fixSubject | candidateHeadSha | candidateSubject | overlapFiles |',
    '|---|---|---|---|---|---|',
    ...candidates.map(c => '| ' + [c.fixSha.slice(0, 12), c.fixDate, c.fixSubject,
      c.candidateHeadSha.slice(0, 12), c.candidateSubject, c.overlapFiles.join(', ')].map(cell).join(' | ') + ' |'),
  ].join('\n');
}

function contains(parent, child) {
  const rel = relative(parent, child);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

function outputPath(repo, path, force) {
  const target = resolve(path);
  let existing = target;
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    if (dirname(existing) === existing) throw new Error('Invalid --out');
    existing = dirname(existing);
  }
  if (existing === target && !lstatSync(target).isDirectory()) throw new Error('--out must be a directory, not a link');
  const out = join(realpathSync.native(existing), relative(existing, target));
  const gitDir = realpathSync.native(git(repo, 'rev-parse', '--absolute-git-dir').trim());
  const common = realpathSync.native(resolve(repo, git(repo, 'rev-parse', '--git-common-dir').trim()));
  if ([repo, gitDir, common].some(root => contains(root, target) || contains(root, out) || contains(out, root))) {
    throw new Error('--out must be outside --repo and cannot contain it');
  }
  if (contains(out, process.cwd()) || dirname(out) === out) throw new Error('Unsafe --out');
  if (existing === target && !force && readdirSync(out).length) throw new Error('Nonempty --out requires --force');
  return out;
}

function validPart(name) {
  return typeof name === 'string' && name && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name)
    && !/^(?:\.git|git~1|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i.test(name);
}

function prepare(repo, manifest) {
  const { cases } = manifest.manifest ?? manifest;
  if (!Array.isArray(cases) || !cases.length) throw new Error('Expected nonempty manifest.cases');
  const ids = new Set(), blinds = new Set();
  function commit(ref) {
    if (typeof ref !== 'string' || !ref.trim()) throw new Error('Expected commit reference');
    return git(repo, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  }
  return cases.map(item => {
    const { id, blindId, exclude = [] } = item;
    if (!validPart(id) || !/^G\d+-[a-zA-Z0-9._-]+$/.test(id) || ids.has(id.toLowerCase())) {
      throw new Error('Invalid or duplicate id');
    }
    if (!validPart(blindId) || blindId.includes('..') || blinds.has(blindId.toLowerCase())) {
      throw new Error('Invalid or duplicate blindId');
    }
    ids.add(id.toLowerCase());
    blinds.add(blindId.toLowerCase());
    if (!Array.isArray(exclude) || !exclude.every(p => typeof p === 'string' && p.trim())) {
      throw new Error('Invalid exclude for ' + id);
    }
    const base = commit(item.base), head = commit(item.head);
    const fix = item.fix == null || item.fix === '' ? null : commit(item.fix);
    if (base === head || !ancestor(repo, base, head)) throw new Error('Expected base ancestor of head for ' + id);
    if (fix && ancestor(repo, fix, head)) throw new Error('head already contains fix for ' + id);
    const paths = ['--', '.', ...defaults.map(p => ':(exclude,glob,icase)**/' + p),
      ...exclude.map(p => ':(exclude)' + p)];
    return { ...item, base, head, fix, paths };
  });
}

// Git writes POSIX tar with byte-counted PAX records for long UTF-8 paths.
function pax(data) {
  const fields = {};
  for (let pos = 0; pos < data.length;) {
    const space = data.indexOf(32, pos);
    const end = pos + Number(data.toString('ascii', pos, space));
    if (space < pos || !Number.isSafeInteger(end) || end <= space || data[end - 1] !== 10) {
      throw new Error('Malformed PAX record');
    }
    const field = data.toString('utf8', space + 1, end - 1);
    const eq = field.indexOf('=');
    fields[field.slice(0, eq)] = field.slice(eq + 1);
    pos = end;
  }
  return fields;
}

function unpack(fd, dest) {
  function take(length) {
    const data = Buffer.allocUnsafe(length);
    for (let pos = 0; pos < length;) {
      const n = readSync(fd, data, pos, length - pos);
      if (!n) throw new Error('Truncated Git archive');
      pos += n;
    }
    return data;
  }
  mkdir(dest);
  let fields = {};
  for (;;) {
    const header = take(512);
    if (header.every(byte => byte === 0)) return;
    const field = (start, len) => header.toString('utf8', start, start + len).split('\0')[0];
    const type = field(156, 1);
    const size = Number(fields.size ?? parseInt(field(124, 12), 8));
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid tar size');
    const pad = (512 - size % 512) % 512;
    if (type === 'g' || type === 'x') {
      const data = take(size);
      if (type === 'x') fields = pax(data);
      take(pad);
      continue;
    }
    const name = fields.path ?? [field(345, 155), field(0, 100)].filter(Boolean).join('/');
    const parts = name.replace(/\/$/, '').split('/');
    if (!parts.every(validPart)) throw new Error('Unsafe archive path ' + name);
    const path = join(dest, ...parts);
    if (type === '5') mkdir(path);
    else if (type === '2') {
      // Never follow an archived link outside the blind snapshot.
      mkdir(dirname(path));
      writeFileSync(path, fields.linkpath ?? field(157, 100), { flag: 'wx' });
    } else if (type === '0' || type === '') {
      mkdir(dirname(path));
      const file = openSync(path, 'wx', parseInt(field(100, 8), 8) & 0o755);
      try {
        for (let left = size; left > 0;) {
          const data = take(Math.min(left, 1024 * 1024));
          for (let pos = 0; pos < data.length;) pos += writeSync(file, data, pos);
          left -= data.length;
        }
      } finally {
        closeSync(file);
      }
    } else throw new Error('Unsupported Git archive entry ' + name);
    fields = {};
    take(pad);
  }
}

function archiveOptions(repo) {
  // Smudge/process filters (including LFS) can fetch or cache objects in the source repository.
  const names = git(repo, 'config', '--name-only', '--null', '--list').split('\0');
  return [...new Set(names)].filter(name => /^filter\..+\.(smudge|process|required)$/.test(name))
    .flatMap(name => ['-c', name + (name.endsWith('.required') ? '=false' : '=')]);
}

function snapshot(repo, head, dir, stage, flags) {
  const tar = join(stage, 'snapshot.tar');
  const output = openSync(tar, 'wx');
  try {
    execFileSync('git', gitArgs(repo, ...flags, 'archive', '--format=tar', head), {
      ...options, stdio: ['ignore', output, 'pipe'],
    });
  } finally {
    closeSync(output);
  }
  const input = openSync(tar, 'r');
  try {
    unpack(input, dir);
  } finally {
    closeSync(input);
    rmSync(tar);
  }
}

function diff(repo, ...args) {
  return git(repo, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', ...args);
}

function names(repo, ...args) {
  return diff(repo, '--name-only', '-z', ...args).split('\0').filter(Boolean);
}

function draft(repo, { fix, paths, id }) {
  const subject = git(repo, 'log', '-1', '--format=%s', fix).trim();
  // Pair raw paths with zero-context sections, avoiding quoted names and rename heuristics.
  const args = ['--no-renames', fix + '~1', fix, ...paths];
  const files = names(repo, ...args);
  const sections = diff(repo, '--unified=0', ...args).split(/^diff --git /m).slice(1);
  const defects = [];
  for (const [i, file] of files.entries()) {
    if (!isCode(file)) continue;
    let first = Infinity, last = 0;
    for (const match of sections[i].matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)) {
      const start = Math.max(1, Number(match[1]));
      first = Math.min(first, start);
      last = Math.max(last, start + Math.max(1, Number(match[2] ?? 1)) - 1);
    }
    if (!last) continue;
    const words = (file + ' ' + subject).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const keywords = [...new Set(words.filter(w => !['fix', 'bug', 'hotfix', 'revert'].includes(w)))];
    if (!keywords.length) keywords.push(file);
    defects.push({
      id: 'D' + (defects.length + 1), severity: 'P1', file, lineRange: [first, last],
      keywords, minKeywordHits: Math.min(2, keywords.length),
    });
  }
  if (!defects.length) throw new Error('No code hunks for ' + id + ', supply defects manually');
  return defects;
}

function exportCase(repo, stage, item, flags) {
  const { id, blindId, base, head, fix, title, spec, paths } = item;
  const blind = join(stage, 'blind', blindId);
  const key = join(stage, 'answer-key', id);
  mkdir(blind);
  mkdir(key);
  snapshot(repo, head, join(blind, 'repo'), stage, flags);
  const files = names(repo, base, head, ...paths);
  writeFileSync(join(blind, 'patch.diff'), lf(diff(repo, base, head, ...paths)));
  writeFileSync(join(blind, 'changed-files.txt'), files.map(file => file + '\n').join(''));
  const context = spec ?? '# PR\n\n' + (title || git(repo, 'log', '--no-merges',
    '--format=%s%n%n%b', base + '..' + head).trim()) + '\n';
  writeFileSync(join(blind, 'spec.md'), lf(context));

  const isDraft = Boolean(fix && item.defects === undefined);
  if (fix) writeFileSync(join(key, 'fix.diff'), lf(diff(repo, fix + '~1', fix)));
  const defects = isDraft ? draft(repo, item) : (item.defects === undefined ? [] : item.defects);
  if (isDraft) {
    writeFileSync(join(key, 'draft-notes.md'), [
      '# 待人工校准', '', '每个文件暂记一条 P1，行号来自修复前版本。请由人工或主会话对照 fix.diff 和 head 快照，',
      '确认缺陷归因、拆分或合并条目，并核准路径、行号、严重度和关键词后再评分。', '',
    ].join('\n'));
  }
  writeFileSync(join(key, 'golden.json'), json({ caseId: id, tier: 'Golden-PR', isCleanControl: !fix, defects }));
  return { id, blindId, base, head, fix, isDraft, changedFiles: files.length, defects: defects.length };
}

function pack(repo, args) {
  if (!args.manifest || !args.out) throw new Error('Expected --manifest and --out');
  const out = outputPath(repo, args.out, args.force);
  const cases = prepare(repo, JSON.parse(readFileSync(args.manifest, 'utf8').trim()));
  mkdir(out);
  const stage = mkdtempSync(join(out, '.pack-'));
  try {
    const flags = archiveOptions(repo);
    const results = cases.map(item => exportCase(repo, stage, item, flags));
    const mapping = Object.fromEntries(results.map(({ blindId, id }) => [blindId, id]));
    const key = join(stage, 'answer-key');
    writeFileSync(join(key, 'mapping.json'), json({ repo, mapping, cases: results }));
    loadBench(key);
    const previous = readdirSync(out).map(name => join(out, name)).filter(file => file !== stage);
    if (previous.length && !args.force) throw new Error('Nonempty --out requires --force');
    for (const path of previous) rmSync(path, { recursive: true, force: true });
    for (const dir of ['blind', 'answer-key']) renameSync(join(stage, dir), join(out, dir));
    return {
      repo, out, mapping, cases: results, total: results.length,
      clean: results.filter(c => !c.fix).length, drafts: results.filter(c => c.isDraft).length,
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function summary({ out, total, clean, drafts }) {
  return [
    '# Golden-PR · ' + out, '',
    total + ' 题，含 ' + clean + ' 道干净对照，' + drafts + ' 道草案待校准。',
    '仅分发独立的 blind/<blindId>/。校准后按 mapping.json 还原题号并评分。', '',
    'node evals/scripts/score-review-bench.mjs --bench "' + join(out, 'answer-key') + '" --pred predictions.json',
  ].join('\n');
}

try {
  const { values } = parseArgs({ options: {
    repo: { type: 'string' }, scan: { type: 'boolean' }, limit: { type: 'string', default: '100' },
    manifest: { type: 'string' }, out: { type: 'string' }, force: { type: 'boolean' }, json: { type: 'boolean' },
  } });
  if (!values.repo) throw new Error('Expected --repo');
  const repo = realpathSync.native(git(realpathSync.native(values.repo), 'rev-parse', '--show-toplevel').trim());
  const result = values.scan ? scan(repo, Number(values.limit)) : pack(repo, values);
  process.stdout.write(values.json ? json(result) : (values.scan ? scanTable(result) : summary(result)) + '\n');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
