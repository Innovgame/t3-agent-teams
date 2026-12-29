#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf '%s\n' 'Usage: resolve-models.sh [--repo PATH] [--json] [--check] [--astra-only|--neon-only|--profile astra-only|neon-only] [--allow-same-family-review]' \
        '                         [--init [--scope user|project|local] [--force] [--dry-run]]'
}

repo=.
scope=user
astra=0 neon=0 profile= same=0 json=0 check=0 init=0 force=0 dry_run=0
while (( $# )); do
    case $1 in
        --repo|--scope|--profile)
            if (( $# < 2 )) || [[ -z $2 || $2 == --* ]]; then
                printf 'Missing value for %s\n' "$1" >&2
                exit 1
            fi
            if [[ $1 == --repo ]]; then repo=$2
            elif [[ $1 == --scope ]]; then scope=$2
            else
                if [[ $2 != astra-only && $2 != neon-only ]]; then
                    printf '%s\n' 'MODELS=invalid file=cli detail=invalid_profile'
                    exit 1
                fi
                if [[ -n $profile && $profile != "$2" ]]; then
                    printf '%s\n' 'MODELS=invalid file=cli detail=conflicting_flags'
                    exit 1
                fi
                profile=$2
            fi
            shift 2 ;;
        --astra-only) astra=1; shift ;;
        --neon-only) neon=1; shift ;;
        --allow-same-family-review) same=1; shift ;;
        --json) json=1; shift ;;
        --check) check=1; shift ;;
        --init) init=1; shift ;;
        --force) force=1; shift ;;
        --dry-run) dry_run=1; shift ;;
        --help|-h) usage; exit 0 ;;
        *) printf 'Unknown argument: %s\n' "$1" >&2; exit 1 ;;
    esac
done
if (( check && init )); then
    printf '%s\n' 'MODELS=invalid file=cli detail=conflicting_flags'
    exit 1
fi
if [[ -n $profile && $profile != astra-only && $profile != neon-only ]]; then
    printf '%s\n' 'MODELS=invalid file=cli detail=invalid_profile'
    exit 1
fi
if (( astra && neon )); then
    printf '%s\n' 'MODELS=invalid file=cli detail=conflicting_flags'
    exit 1
fi
if (( astra )); then
    if [[ -n $profile && $profile != astra-only ]]; then
        printf '%s\n' 'MODELS=invalid file=cli detail=conflicting_flags'
        exit 1
    fi
    profile=astra-only
fi
if (( neon )); then
    if [[ -n $profile && $profile != neon-only ]]; then
        printf '%s\n' 'MODELS=invalid file=cli detail=conflicting_flags'
        exit 1
    fi
    profile=neon-only
fi
case $scope in
    user|project|local) ;;
    *) printf 'Unknown scope: %s\n' "$scope" >&2; exit 1 ;;
esac

user_config=${T3_AGENT_TEAMS_CONFIG:-}
home_dir=${HOME:-}
default_config=
if [[ -n $home_dir ]]; then
    default_config="${home_dir%/}/.t3/agent-teams.json"
elif [[ -z $user_config || $user_config == '~' || $user_config == '~/'* || $repo == '~' || $repo == '~/'* ]]; then
    printf '%s\n' 'MODELS=invalid file=user detail=home_unavailable'
    exit 1
fi
if [[ $user_config == '~' || $user_config == '~/'* ]]; then user_config="${home_dir%/}${user_config:1}"; fi
if [[ $repo == '~' || $repo == '~/'* ]]; then repo="${home_dir%/}${repo:1}"; fi
case $OSTYPE in
    msys*|cygwin*)
        repo=$(cygpath -aw -- "$repo")
        if [[ -n $default_config ]]; then default_config=$(cygpath -aw -- "$default_config"); fi
        if [[ $user_config == /* ]]; then
            user_config=$(cygpath -aw -- "$user_config")
        fi
        ;;
esac

defaults=$(cat <<'DEFAULTS'
{
  "orchestrator": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{},"fallbacks":[]},
  "builder": {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"high"},"modes":{"hard_coding":{"reasoningEffort":"xhigh"}},"fallbacks":[]},
  "researcher": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{"deep":{"thought_level":"xhigh"}},"fallbacks":[]},
  "logic_reviewer": {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"xhigh"},"modes":{"routine_review":{"reasoningEffort":"high"},"plan_critique":{"reasoningEffort":"high"},"plan_critique_high_risk":{"reasoningEffort":"xhigh"},"code_review_max":{"reasoningEffort":"max"}},"fallbacks":[]},
  "global_reviewer": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{"deep":{"thought_level":"xhigh"}},"fallbacks":[]},
  "designer": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{"deep":{"thought_level":"xhigh"}},"fallbacks":[]},
  "visual_reviewer": {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"high"},"modes":{"deep":{"reasoningEffort":"xhigh"}},"fallbacks":[]}
}
DEFAULTS
)
schema_url=https://raw.githubusercontent.com/Innovgame/t3-agent-teams/main/skills/agent-teams/schemas/models.schema.json
export MSYS2_ARG_CONV_EXCL='*'
if command -v node >/dev/null 2>&1; then
    exec node - "$repo" "$scope" "$json$check$init$force$dry_run$same" "$profile" "$user_config" "$default_config" "$schema_url" "$defaults" <<'NODE'
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { randomBytes } = require('crypto');
const { TextDecoder } = require('util');

const [repo, scope, flags, cliProfile, userConfig, defaultConfig, schemaUrl, defaults] = process.argv.slice(2);
const [json, check, init, force, dryRun, same] = Array.from(flags, flag => flag === '1');
const roles = JSON.parse(defaults);
const allowedModes = Object.fromEntries(Object.keys(roles).map(name => [name, Object.keys(roles[name].modes)]));
const localName = '.t3-agent-teams.local.json';
const nonWhitespace = /[^\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/;
let errorFile = repo;

function fail(detail) {
    throw new Error(detail);
}

function readUtf8(file) {
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
}

function readJson(file) {
    const content = readUtf8(file);
    let value;
    try { value = JSON.parse(content); } catch (_) { fail('invalid_json'); }
    // JSON.parse keeps the last duplicate. Inspect the parsed input's key tokens.
    const tokens = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|[{}\[\]]|[ \t\r\n]*:/g;
    const frames = [];
    let previous;
    for (const [token] of content.matchAll(tokens)) {
        if (token === '{' || token === '[') {
            frames.push(new Set());
            if (frames.length > 16) fail('invalid_json');
        } else if (token === '}' || token === ']') {
            frames.pop();
        } else if (token.endsWith(':')) {
            const key = JSON.parse(previous).replace(/[A-Z]/g, letter => letter.toLowerCase());
            const keys = frames[frames.length - 1];
            if (keys.has(key)) fail('duplicate_key');
            keys.add(key);
        }
        previous = token;
    }
    return value;
}

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const nonblank = value => typeof value === 'string' && nonWhitespace.test(value);

function assertObject(value, location, allowed) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(location + ' must be an object');
    for (const key of Object.keys(value)) {
        if (allowed && !allowed.includes(key)) fail(location + ' has an unknown key: ' + key);
    }
}

function assertString(value, location) {
    if (!nonblank(value)) fail(location + ' must be a nonblank string');
}

function assertOptions(value, location) {
    assertObject(value, location);
    for (const [key, option] of Object.entries(value)) {
        if (typeof option !== 'boolean' && !nonblank(option)) fail(location + '.' + key + ' must be a nonblank string or boolean');
    }
}

function assertRole(value, location, modes, fallback = false) {
    const fields = ['providerInstanceId', 'model', 'options', 'modes'];
    if (!fallback) fields.push('fallbacks');
    assertObject(value, location, fields);
    if (fallback || has(value, 'providerInstanceId')) {
        assertString(value.providerInstanceId, location + '.providerInstanceId');
        assertString(value.model, location + '.model');
    } else if (has(value, 'model')) {
        assertString(value.model, location + '.model');
    }
    if (has(value, 'options')) assertOptions(value.options, location + '.options');
    if (has(value, 'modes')) {
        assertObject(value.modes, location + '.modes', modes);
        for (const [mode, options] of Object.entries(value.modes)) assertOptions(options, location + '.modes.' + mode);
    }
    if (has(value, 'fallbacks')) {
        if (!Array.isArray(value.fallbacks)) fail(location + '.fallbacks must be an array');
        value.fallbacks.forEach((item, index) => assertRole(item, location + '.fallbacks[' + index + ']', modes, true));
    }
}

const modelRefPattern = /^[^\u0000-\u0020\u007F\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000/]+\/[^\u0000-\u0020\u007F\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000/]+$/;

function assertModelRef(value, location) {
    if (typeof value !== 'string' || !modelRefPattern.test(value)) {
        fail(location + ' must be in provider/model format');
    }
}

function readTemporary(value) {
    assertObject(value, 'temporary', ['profile', 'disabledProviders', 'disabledModels', 'allowSameFamilyReview', 'expiresAt']);
    if (has(value, 'profile') && !['astra-only', 'neon-only'].includes(value.profile)) fail('invalid temporary.profile');
    if (has(value, 'allowSameFamilyReview') && typeof value.allowSameFamilyReview !== 'boolean') fail('invalid temporary.allowSameFamilyReview');
    if (has(value, 'disabledProviders')) {
        if (!Array.isArray(value.disabledProviders)) fail('invalid temporary.disabledProviders');
        value.disabledProviders.forEach(id => assertString(id, 'temporary.disabledProviders[]'));
    }
    if (has(value, 'disabledModels')) {
        if (!Array.isArray(value.disabledModels)) fail('invalid temporary.disabledModels');
        value.disabledModels.forEach(id => assertModelRef(id, 'temporary.disabledModels[]'));
    }
    if (has(value, 'expiresAt')) {
        const stamp = value.expiresAt;
        assertString(stamp, 'temporary.expiresAt');
        const date = new Date(stamp);
        if (!Number.isFinite(+date) || stamp.startsWith('0000') || date.toISOString().replace('.000Z', 'Z') !== stamp ||
            stamp.length !== 20) fail('invalid temporary.expiresAt');
        if (+date <= Date.now()) return { policy: {}, expired: true };
    }
    return { policy: value, expired: false };
}

function modelFamily(role) {
    if (role.blocked || role.providerInstanceId == null || role.model == null) return null;
    const provider = String(role.providerInstanceId).trim().toLowerCase();
    const model = String(role.model).trim().toLowerCase();
    if (/claude/.test(model) || /claude|anthropic/.test(provider)) return 'claude';
    if (/gemini/.test(model)) return 'gemini';
    if (/^(?:gpt|o[1-9]|codex)/.test(model) || /codex|openai/.test(provider)) return 'openai';
    if (/antigravity|google/.test(provider)) return 'gemini';
    return provider;
}

function compareFamilies(first, second) {
    const a = modelFamily(first), b = modelFamily(second);
    return a == null || b == null ? null : a !== b;
}

function applyTemporary(name, role, base, policy) {
    if (policy.profile === 'astra-only') {
        const effort = options => ({ reasoningEffort: options.reasoningEffort ?? options.thought_level });
        Object.assign(role, { providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: name === 'global_reviewer' ? { reasoningEffort: 'xhigh' } : effort(base.options),
            modes: Object.fromEntries(Object.entries(base.modes).map(([key, opts]) => [key, effort(opts)])),
            source: 'temporary', fallbacksSource: 'temporary', fallbacks: [], trustedFallbacks: [] });
    } else if (policy.profile === 'neon-only') {
        const effort = options => {
            const raw = options.reasoningEffort ?? options.thought_level;
            return { thought_level: raw === 'max' ? 'xhigh' : raw };
        };
        Object.assign(role, { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: name === 'logic_reviewer' ? { thought_level: 'xhigh' } : effort(base.options),
            modes: Object.fromEntries(Object.entries(base.modes).map(([key, opts]) => [key, effort(opts)])),
            source: 'temporary', fallbacksSource: 'temporary', fallbacks: [], trustedFallbacks: [] });
    }
    const enabled = target => !policy.disabledProviders.includes(target.providerInstanceId)
        && !policy.disabledModels.includes(target.providerInstanceId + '/' + target.model);
    role.fallbacks = role.fallbacks.filter(enabled);
    role.trustedFallbacks = role.trustedFallbacks.filter(enabled);
    if (enabled(role)) return;
    const next = role.trustedFallbacks.shift();
    if (next) Object.assign(role, next, { source: 'user', fallbackPromoted: true });
    else Object.assign(role, { blocked: true, model: null, providerInstanceId: null, options: {}, modes: {}, source: 'temporary' });
    role.fallbacks = role.trustedFallbacks;
    role.fallbacksSource = 'user';
}

function mergeRole(role, changes, source) {
    if (has(changes, 'providerInstanceId') && role.providerInstanceId !== changes.providerInstanceId) {
        role.providerInstanceId = changes.providerInstanceId;
        role.options = {};
        role.modes = {};
    }
    if (has(changes, 'model')) role.model = changes.model;
    if (has(changes, 'options')) role.options = { ...role.options, ...changes.options };
    for (const [mode, options] of Object.entries(changes.modes || {})) {
        role.modes[mode] = { ...role.modes[mode], ...options };
    }
    if (has(changes, 'fallbacks')) {
        role.fallbacks = changes.fallbacks;
        role.fallbacks.forEach(expandModes);
        role.fallbacksSource = source;
        if (source === 'user') role.trustedFallbacks = role.fallbacks;
    }
    role.source = source;
    role.needsApproval ||= source === 'project' || source === 'local';
}

function expandModes(target) {
    target.options ??= {};
    target.modes ??= {};
    for (const [mode, options] of Object.entries(target.modes)) {
        target.modes[mode] = { ...target.options, ...options };
    }
}

function git(directory, ...args) {
    const result = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8' });
    return { code: result.status, output: (result.stdout || '').replace(/\r?\n$/, '') };
}

function assertUntracked(root) {
    const tracked = git(root, 'ls-files', '--', localName);
    if (tracked.code !== 0) {
        fail(entry(path.join(root, localName)) ? 'git_tracking_unverified' : 'git_ls_files_failed');
    }
    if (tracked.output) fail('reason=local_config_tracked_in_git');
}

function entry(file) {
    try { return fs.lstatSync(file); } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
    }
}

function findGitAncestor(directory) {
    for (;;) {
        if (entry(path.join(directory, '.git'))) return directory;
        const parent = path.dirname(directory);
        if (parent === directory) return undefined;
        directory = parent;
    }
}

function assertWritePath(target) {
    const parent = path.dirname(target);
    if (parent === target) fail('target_must_be_a_regular_file');
    const ancestors = [];
    for (let directory = parent;; directory = path.dirname(directory)) {
        ancestors.unshift(directory);
        if (directory === path.dirname(directory)) break;
    }
    for (const directory of ancestors) {
        const info = entry(directory);
        if (!info) continue;
        if (info.isSymbolicLink()) fail('unsafe_parent_link: ' + directory);
        if (!info.isDirectory()) fail('parent_must_be_a_directory: ' + directory);
    }
    const info = entry(target);
    if (info && !info.isFile()) fail('target_must_be_a_regular_file');
    return Boolean(info);
}

function initialize(target, root, inGit) {
    errorFile = target;
    if (scope === 'local') {
        if (!inGit) fail('local_scope_requires_git_worktree; use project or user scope');
        assertUntracked(root);
    }
    if (assertWritePath(target) && !force) fail('config_already_exists');
    if (scope === 'local') {
        const result = git(root, 'rev-parse', '--git-path', 'info/exclude');
        if (result.code !== 0 || !result.output) fail('git_exclude_path_unavailable');
        const exclude = path.resolve(root, result.output);
        errorFile = exclude;
        const existed = assertWritePath(exclude);
        const rule = '/' + localName;
        if (dryRun) {
            console.log("DRY RUN  Ensure '%s' is ignored via '%s'.", rule, exclude);
        } else {
            fs.mkdirSync(path.dirname(exclude), { recursive: true });
            assertWritePath(exclude);
            const existing = existed ? readUtf8(exclude) : '';
            if (!existing.split(/\r?\n/).includes(rule)) {
                fs.appendFileSync(exclude, (existing && !existing.endsWith('\n') ? '\n' : '') + rule + '\n');
            }
            if (git(root, 'check-ignore', '-q', '--no-index', '--', localName).code !== 0) fail('local_config_ignore_not_effective');
            errorFile = target;
            assertUntracked(root);
        }
    }
    if (dryRun) {
        console.log("DRY RUN  Initialize %s config '%s'.", scope, target);
        return;
    }
    const parent = path.dirname(target);
    fs.mkdirSync(parent, { recursive: true });
    const exists = assertWritePath(target);
    const template = JSON.stringify({ $schema: schemaUrl, roles: {} }, null, 2) + '\n';
    if (force && exists) {
        const staged = path.join(parent, '.agent-teams.' + randomBytes(16).toString('hex') + '.tmp');
        fs.writeFileSync(staged, template, { flag: 'wx' });
        try { fs.renameSync(staged, target); } finally {
            if (entry(staged)) fs.unlinkSync(staged);
        }
    } else {
        fs.writeFileSync(target, template, { flag: 'wx' });
    }
    console.log("Initialized %s config '%s'.", scope, target);
}

function main() {
    let root;
    let inGit = false;
    if (!(init && scope === 'user')) {
        root = path.resolve(repo);
        if (!entry(root) || !fs.statSync(root).isDirectory()) fail('repo_must_be_a_directory');
        const result = git(root, 'rev-parse', '--show-toplevel');
        inGit = result.code === 0 && Boolean(result.output);
        if (inGit) root = path.resolve(result.output);
        else {
            const gitAncestor = findGitAncestor(root);
            if (gitAncestor) {
                for (const directory of [root, gitAncestor]) {
                    const localPath = path.join(directory, localName);
                    if (entry(localPath)) {
                        errorFile = localPath;
                        fail('git_tracking_unverified');
                    }
                }
            }
        }
    }

    const userPath = nonblank(userConfig) ? userConfig : defaultConfig;
    if (!userPath) {
        errorFile = 'user';
        fail('home_unavailable');
    }
    const files = { user: path.resolve(userPath) };
    if (root) {
        files.project = path.join(root, '.t3-agent-teams.json');
        files.local = path.join(root, localName);
    }
    if (init) return initialize(files[scope], root, inGit);

    if (inGit) {
        errorFile = files.local;
        assertUntracked(root);
    }
    for (const role of Object.values(roles)) {
        role.source = 'default';
        role.fallbacksSource = 'default';
        role.trustedFallbacks = [];
        role.needsApproval = false;
    }
    let temporary = {};
    let temporaryFromUser = false;
    let temporaryExpired = false;
    const found = {};
    for (const [source, file] of Object.entries(files)) {
        errorFile = file;
        if (!entry(file)) continue;
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail('config_must_be_a_regular_file');
        const config = readJson(file);
        assertObject(config, 'config', ['$schema', 'roles', 'temporary']);
        if (has(config, 'temporary')) {
            if (source !== 'user') fail('temporary is user-only');
            const parsed = readTemporary(config.temporary);
            temporary = parsed.policy;
            temporaryExpired = parsed.expired;
            temporaryFromUser = Object.keys(temporary).length > 0;
        }
        if (has(config, '$schema')) assertString(config.$schema, 'config.$schema');
        if (has(config, 'roles')) {
            assertObject(config.roles, 'roles', Object.keys(roles));
            for (const [name, changes] of Object.entries(config.roles)) {
                assertRole(changes, 'roles.' + name, allowedModes[name]);
                mergeRole(roles[name], changes, source);
            }
        }
        found[source] = file;
    }
    Object.values(roles).forEach(expandModes);
    if (cliProfile) temporary.profile = cliProfile;
    if (same) temporary.allowSameFamilyReview = true;
    const active = Object.keys(temporary).length > 0;
    const temporaryNoExpiry = temporaryFromUser && !has(temporary, 'expiresAt');
    if (active) {
        temporary.allowSameFamilyReview ??= false;
        temporary.disabledProviders ??= [];
        temporary.disabledModels ??= [];
        if (temporaryNoExpiry) temporary.noExpiry = true;
        const base = JSON.parse(defaults);
        for (const [name, role] of Object.entries(roles)) applyTemporary(name, role, base[name], temporary);
    }
    const crossFamily = {
        dualReview: compareFamilies(roles.logic_reviewer, roles.global_reviewer),
        builderVsLogicReview: compareFamilies(roles.builder, roles.logic_reviewer),
        builderVsGlobalReview: compareFamilies(roles.builder, roles.global_reviewer),
        designVsVisualReview: compareFamilies(roles.designer, roles.visual_reviewer),
    };
    const warnings = [];
    if (temporaryExpired) warnings.push('temporary_expired');
    if (crossFamily.dualReview === false) warnings.push('same_family_dual_review');
    if (crossFamily.builderVsLogicReview === false && crossFamily.builderVsGlobalReview === false) {
        warnings.push('same_family_all_reviewers_as_builder');
    }
    if (crossFamily.designVsVisualReview === false) warnings.push('same_family_ui_review');
    const sources = Object.keys(found);
    const status = sources.length ? 'configured' : 'default';
    const approvalRequired = Object.values(roles).some(role => role.needsApproval);
    const approval = approvalRequired ? 'required' : 'none';
    let summary = ' approval=' + approval + ' sources=' + (sources.join(',') || 'none');
    if (active) {
        summary += ' temporary=active sameFamily=' + temporary.allowSameFamilyReview;
        if (temporaryNoExpiry) summary += ' noExpiry=true';
        const blocked = Object.keys(roles).filter(name => roles[name].blocked);
        if (blocked.length) summary += ' blocked=' + blocked.join(',');
    }
    if (warnings.length) summary += ' warnings=' + warnings.join(',');
    if (check) console.log('MODELS=valid' + summary);
    else if (json) console.log(JSON.stringify({ status, approvalRequired, sources, files: found, crossFamily, warnings, roles, temporary: active ? temporary : undefined }, null, 2));
    else {
        console.log('MODELS=' + status + summary);
        for (const [name, role] of Object.entries(roles)) {
            const suffix = role.needsApproval ? ' approval=required' : '';
            if (role.blocked) { console.log(name + ': blocked' + suffix); continue; }
            const target = (role.providerInstanceId + '/' + role.model).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
            console.log('%s: %s options=%s modes=%s fallbacks=%d source=%s%s', name, target,
                JSON.stringify(role.options), JSON.stringify(role.modes), role.fallbacks.length, role.source, suffix);
        }
    }
}

try { main(); } catch (error) {
    const singleLine = value => String(value).replace(/[\r\n]+/g, ' ');
    console.log('MODELS=invalid file=' + singleLine(errorFile) + ' detail=' + singleLine(error.message));
    process.exitCode = 1;
}
NODE
elif command -v python3 >/dev/null 2>&1; then
    PYTHONIOENCODING=utf-8 exec python3 - "$repo" "$scope" "$json$check$init$force$dry_run$same" "$profile" "$user_config" "$default_config" "$schema_url" "$defaults" <<'PYTHON'
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")

repo, scope, flags, cli_profile, user_config, default_config, schema_url, defaults = sys.argv[1:]
as_json, check, init, force, dry_run, same = [flag == "1" for flag in flags]
roles = json.loads(defaults)
allowed_modes = {name: role["modes"].keys() for name, role in roles.items()}
local_name = ".t3-agent-teams.local.json"
non_whitespace = re.compile(r"[^\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]")
error_file = repo


def read_utf8(file):
    with open(file, encoding="utf-8-sig", newline="") as stream:
        return stream.read()


def read_json(file):
    def pairs_to_dict(pairs):
        keys = set()
        for key, _ in pairs:
            folded = re.sub(r"[A-Z]", lambda match: match[0].lower(), key)
            if folded in keys:
                raise ValueError("duplicate_key")
            keys.add(folded)
        return dict(pairs)

    def reject_constant(_):
        raise ValueError("invalid_json")

    def check_depth(value, depth):
        if isinstance(value, (dict, list)):
            if depth > 16:
                raise ValueError("invalid_json")
            for item in value.values() if isinstance(value, dict) else value:
                check_depth(item, depth + 1)

    try:
        value = json.loads(read_utf8(file), object_pairs_hook=pairs_to_dict,
                           parse_constant=reject_constant, parse_int=lambda _: 0, parse_float=lambda _: 0)
    except (json.JSONDecodeError, RecursionError) as error:
        raise ValueError("invalid_json") from error
    check_depth(value, 1)
    return value


def nonblank(value):
    return isinstance(value, str) and non_whitespace.search(value)


def assert_object(value, location, allowed=None):
    if not isinstance(value, dict):
        raise ValueError(location + " must be an object")
    for key in value:
        if allowed is not None and key not in allowed:
            raise ValueError(location + " has an unknown key: " + key)


def assert_string(value, location):
    if not nonblank(value):
        raise ValueError(location + " must be a nonblank string")


def assert_options(value, location):
    assert_object(value, location)
    for key, option in value.items():
        if not isinstance(option, bool) and not nonblank(option):
            raise ValueError(f"{location}.{key} must be a nonblank string or boolean")


def assert_role(value, location, modes, fallback=False):
    fields = ["providerInstanceId", "model", "options", "modes"]
    if not fallback:
        fields.append("fallbacks")
    assert_object(value, location, fields)
    if fallback or "providerInstanceId" in value:
        assert_string(value.get("providerInstanceId"), location + ".providerInstanceId")
        assert_string(value.get("model"), location + ".model")
    elif "model" in value:
        assert_string(value["model"], location + ".model")
    if "options" in value:
        assert_options(value["options"], location + ".options")
    if "modes" in value:
        assert_object(value["modes"], location + ".modes", modes)
        for mode, options in value["modes"].items():
            assert_options(options, f"{location}.modes.{mode}")
    if "fallbacks" in value:
        if not isinstance(value["fallbacks"], list):
            raise ValueError(location + ".fallbacks must be an array")
        for index, item in enumerate(value["fallbacks"]):
            assert_role(item, f"{location}.fallbacks[{index}]", modes, True)


def merge_role(role, changes, source):
    if "providerInstanceId" in changes and role["providerInstanceId"] != changes["providerInstanceId"]:
        role["providerInstanceId"] = changes["providerInstanceId"]
        role["options"] = {}
        role["modes"] = {}
    if "model" in changes:
        role["model"] = changes["model"]
    role["options"].update(changes.get("options", {}))
    for mode, options in changes.get("modes", {}).items():
        role["modes"].setdefault(mode, {}).update(options)
    if "fallbacks" in changes:
        role["fallbacks"] = changes["fallbacks"]
        for fallback in role["fallbacks"]:
            expand_modes(fallback)
        role["fallbacksSource"] = source
        if source == "user":
            role["trustedFallbacks"] = role["fallbacks"]
    role["source"] = source
    role["needsApproval"] = role["needsApproval"] or source in ("project", "local")


def expand_modes(target):
    options = target.setdefault("options", {})
    modes = target.setdefault("modes", {})
    for mode, overrides in modes.items():
        modes[mode] = {**options, **overrides}


def git(directory, *args):
    try:
        result = subprocess.run(["git", "-C", directory, *args], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, encoding="utf-8", errors="replace")
    except OSError:
        return 127, ""
    return result.returncode, re.sub(r"\r?\n$", "", result.stdout, count=1)


def assert_untracked(root):
    code, output = git(root, "ls-files", "--", local_name)
    if code != 0:
        if entry(os.path.join(root, local_name)) is not None:
            raise ValueError("git_tracking_unverified")
        raise ValueError("git_ls_files_failed")
    if output:
        raise ValueError("reason=local_config_tracked_in_git")


def entry(file):
    try:
        return os.lstat(file)
    except FileNotFoundError:
        return None


def find_git_ancestor(directory):
    while True:
        if entry(os.path.join(directory, ".git")) is not None:
            return directory
        parent = os.path.dirname(directory)
        if parent == directory:
            return None
        directory = parent


def is_link(info):
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def assert_write_path(target):
    parent = os.path.dirname(target)
    if parent == target:
        raise ValueError("target_must_be_a_regular_file")
    ancestors = [parent]
    while os.path.dirname(ancestors[-1]) != ancestors[-1]:
        ancestors.append(os.path.dirname(ancestors[-1]))
    for directory in reversed(ancestors):
        info = entry(directory)
        if info is None:
            continue
        if is_link(info):
            raise ValueError("unsafe_parent_link: " + directory)
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError("parent_must_be_a_directory: " + directory)
    info = entry(target)
    if info is not None and (is_link(info) or not stat.S_ISREG(info.st_mode)):
        raise ValueError("target_must_be_a_regular_file")
    return info is not None


def initialize(target, root, in_git):
    global error_file
    error_file = target
    if scope == "local":
        if not in_git:
            raise ValueError("local_scope_requires_git_worktree; use project or user scope")
        assert_untracked(root)
    if assert_write_path(target) and not force:
        raise ValueError("config_already_exists")
    if scope == "local":
        code, output = git(root, "rev-parse", "--git-path", "info/exclude")
        if code != 0 or not output:
            raise ValueError("git_exclude_path_unavailable")
        exclude = os.path.abspath(os.path.join(root, output))
        error_file = exclude
        existed = assert_write_path(exclude)
        rule = "/" + local_name
        if dry_run:
            print(f"DRY RUN  Ensure '{rule}' is ignored via '{exclude}'.")
        else:
            os.makedirs(os.path.dirname(exclude), exist_ok=True)
            assert_write_path(exclude)
            existing = read_utf8(exclude) if existed else ""
            if rule not in re.split(r"\r?\n", existing):
                prefix = "\n" if existing and not existing.endswith("\n") else ""
                with open(exclude, "ab") as stream:
                    stream.write((prefix + rule + "\n").encode("ascii"))
            if git(root, "check-ignore", "-q", "--no-index", "--", local_name)[0] != 0:
                raise ValueError("local_config_ignore_not_effective")
            error_file = target
            assert_untracked(root)
    if dry_run:
        print(f"DRY RUN  Initialize {scope} config '{target}'.")
        return
    parent = os.path.dirname(target)
    os.makedirs(parent, exist_ok=True)
    exists = assert_write_path(target)
    template = (json.dumps({"$schema": schema_url, "roles": {}}, indent=2) + "\n").encode("utf-8")
    if force and exists:
        with tempfile.NamedTemporaryFile(dir=parent, prefix=".agent-teams.", suffix=".tmp", delete=False) as stream:
            staged = stream.name
        try:
            with open(staged, "wb") as stream:
                stream.write(template)
            os.replace(staged, target)
        finally:
            if os.path.lexists(staged):
                os.unlink(staged)
    else:
        with open(target, "xb") as stream:
            stream.write(template)
    print(f"Initialized {scope} config '{target}'.")


MODEL_REF_PATTERN = re.compile(r"\A[^\x00-\x20\x7F\x85\xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000/]+/[^\x00-\x20\x7F\x85\xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000/]+\Z")


def assert_model_ref(value, location):
    if not isinstance(value, str) or not MODEL_REF_PATTERN.fullmatch(value):
        raise ValueError(f"{location} must be in provider/model format")


def read_temporary(value):
    assert_object(value, "temporary", ("profile", "disabledProviders", "disabledModels", "allowSameFamilyReview", "expiresAt"))
    if "profile" in value and value["profile"] not in ("astra-only", "neon-only"):
        raise ValueError("invalid temporary.profile")
    if not isinstance(value.get("allowSameFamilyReview", False), bool):
        raise ValueError("invalid temporary.allowSameFamilyReview")
    if not isinstance(value.get("disabledProviders", []), list):
        raise ValueError("invalid temporary.disabledProviders")
    for provider in value.get("disabledProviders", []):
        assert_string(provider, "temporary.disabledProviders[]")
    if not isinstance(value.get("disabledModels", []), list):
        raise ValueError("invalid temporary.disabledModels")
    for model_ref in value.get("disabledModels", []):
        assert_model_ref(model_ref, "temporary.disabledModels[]")
    if "expiresAt" in value:
        stamp = value["expiresAt"]
        assert_string(stamp, "temporary.expiresAt")
        try:
            date = datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            if date.isoformat().replace("+00:00", "Z") != stamp:
                raise ValueError()
        except ValueError:
            raise ValueError("invalid temporary.expiresAt")
        if date <= datetime.now(timezone.utc):
            return {}, True
    return value, False


def model_family(role):
    if role.get("blocked") or role.get("providerInstanceId") is None or role.get("model") is None:
        return None
    provider = str(role["providerInstanceId"]).strip().lower()
    model = str(role["model"]).strip().lower()
    if "claude" in model or re.search(r"claude|anthropic", provider):
        return "claude"
    if "gemini" in model:
        return "gemini"
    if re.search(r"^(?:gpt|o[1-9]|codex)", model) or re.search(r"codex|openai", provider):
        return "openai"
    if re.search(r"antigravity|google", provider):
        return "gemini"
    return provider


def compare_families(first, second):
    a, b = model_family(first), model_family(second)
    return None if (a is None or b is None) else a != b


def apply_temporary(name, role, base, policy):
    if policy.get("profile") == "astra-only":
        def effort(opts):
            return {"reasoningEffort": opts.get("reasoningEffort", opts.get("thought_level"))}
        role.update(providerInstanceId="codex", model="gpt-6.3-astra",
                    options={"reasoningEffort": "xhigh"} if name == "global_reviewer" else effort(base["options"]),
                    modes={k: effort(v) for k, v in base["modes"].items()}, source="temporary",
                    fallbacksSource="temporary", fallbacks=[], trustedFallbacks=[])
    elif policy.get("profile") == "neon-only":
        def neon_effort(opts):
            raw = opts.get("reasoningEffort", opts.get("thought_level"))
            return {"thought_level": "xhigh" if raw == "max" else raw}
        role.update(providerInstanceId="antigravity", model="gemini-4-neon",
                    options={"thought_level": "xhigh"} if name == "logic_reviewer" else neon_effort(base["options"]),
                    modes={k: neon_effort(v) for k, v in base["modes"].items()}, source="temporary",
                    fallbacksSource="temporary", fallbacks=[], trustedFallbacks=[])
    disabled = policy["disabledProviders"]
    disabled_models = policy["disabledModels"]
    def enabled(item):
        return (item["providerInstanceId"] not in disabled
                and f"{item['providerInstanceId']}/{item['model']}" not in disabled_models)
    for key in ("fallbacks", "trustedFallbacks"):
        role[key] = [item for item in role[key] if enabled(item)]
    if enabled(role):
        return
    if role["trustedFallbacks"]:
        role.update(role["trustedFallbacks"].pop(0), source="user", fallbackPromoted=True)
    else:
        role.update(blocked=True, model=None, providerInstanceId=None, options={}, modes={}, source="temporary")
    role.update(fallbacks=role["trustedFallbacks"], fallbacksSource="user")


def main():
    global error_file
    root = None
    in_git = False
    if not (init and scope == "user"):
        root = os.path.abspath(repo)
        if not os.path.isdir(root):
            raise ValueError("repo_must_be_a_directory")
        code, output = git(root, "rev-parse", "--show-toplevel")
        in_git = code == 0 and bool(output)
        if in_git:
            root = os.path.abspath(output)
        else:
            git_ancestor = find_git_ancestor(root)
            if git_ancestor:
                for directory in (root, git_ancestor):
                    local_path = os.path.join(directory, local_name)
                    if entry(local_path) is not None:
                        error_file = local_path
                        raise ValueError("git_tracking_unverified")

    user_path = user_config if nonblank(user_config) else default_config
    if not user_path:
        error_file = "user"
        raise ValueError("home_unavailable")
    files = {"user": os.path.abspath(user_path)}
    if root:
        files["project"] = os.path.join(root, ".t3-agent-teams.json")
        files["local"] = os.path.join(root, local_name)
    if init:
        initialize(files[scope], root, in_git)
        return
    if in_git:
        error_file = files["local"]
        assert_untracked(root)
    for role in roles.values():
        role["source"] = "default"
        role["fallbacksSource"] = "default"
        role["trustedFallbacks"] = []
        role["needsApproval"] = False
    temporary = {}
    temporary_from_user = False
    temporary_expired = False
    found = {}
    for source, file in files.items():
        error_file = file
        if entry(file) is None:
            continue
        if not os.path.isfile(file):
            raise ValueError("config_must_be_a_regular_file")
        config = read_json(file)
        assert_object(config, "config", ("$schema", "roles", "temporary"))
        if "temporary" in config:
            if source != "user":
                raise ValueError("temporary is user-only")
            temporary, temporary_expired = read_temporary(config["temporary"])
            temporary_from_user = bool(temporary)
        if "$schema" in config:
            assert_string(config["$schema"], "config.$schema")
        if "roles" in config:
            assert_object(config["roles"], "roles", roles)
            for name, changes in config["roles"].items():
                assert_role(changes, "roles." + name, allowed_modes[name])
                merge_role(roles[name], changes, source)
        found[source] = file
    for role in roles.values():
        expand_modes(role)

    if cli_profile:
        temporary["profile"] = cli_profile
    if same:
        temporary["allowSameFamilyReview"] = True
    temporary_no_expiry = temporary_from_user and "expiresAt" not in temporary
    if temporary:
        temporary.setdefault("disabledProviders", [])
        temporary.setdefault("disabledModels", [])
        temporary.setdefault("allowSameFamilyReview", False)
        if temporary_no_expiry:
            temporary["noExpiry"] = True
        base = json.loads(defaults)
        for name, role in roles.items():
            apply_temporary(name, role, base[name], temporary)
    cross_family = {
        "dualReview": compare_families(roles["logic_reviewer"], roles["global_reviewer"]),
        "builderVsLogicReview": compare_families(roles["builder"], roles["logic_reviewer"]),
        "builderVsGlobalReview": compare_families(roles["builder"], roles["global_reviewer"]),
        "designVsVisualReview": compare_families(roles["designer"], roles["visual_reviewer"]),
    }
    warnings = []
    if temporary_expired:
        warnings.append("temporary_expired")
    if cross_family["dualReview"] is False:
        warnings.append("same_family_dual_review")
    if cross_family["builderVsLogicReview"] is False and cross_family["builderVsGlobalReview"] is False:
        warnings.append("same_family_all_reviewers_as_builder")
    if cross_family["designVsVisualReview"] is False:
        warnings.append("same_family_ui_review")
    sources = list(found)
    status = "configured" if sources else "default"
    approval_required = any(role["needsApproval"] for role in roles.values())
    approval = "required" if approval_required else "none"
    summary = f" approval={approval} sources={','.join(sources) or 'none'}"
    if temporary:
        summary += " temporary=active sameFamily=" + str(temporary["allowSameFamilyReview"]).lower()
        if temporary_no_expiry:
            summary += " noExpiry=true"
        blocked = [name for name, role in roles.items() if role.get("blocked")]
        if blocked:
            summary += " blocked=" + ",".join(blocked)
    if warnings:
        summary += " warnings=" + ",".join(warnings)
    if check:
        print("MODELS=valid" + summary)
    elif as_json:
        result = dict(status=status, approvalRequired=approval_required, sources=sources, files=found,
                      crossFamily=cross_family, warnings=warnings, roles=roles)
        if temporary:
            result["temporary"] = temporary
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        print("MODELS=" + status + summary)
        for name, role in roles.items():
            options = json.dumps(role["options"], separators=(",", ":"), ensure_ascii=False)
            modes = json.dumps(role["modes"], separators=(",", ":"), ensure_ascii=False)
            suffix = " approval=required" if role["needsApproval"] else ""
            if role.get("blocked"):
                print(f"{name}: blocked{suffix}")
                continue
            target = (role["providerInstanceId"] + "/" + role["model"]).replace("\r", "\\r").replace("\n", "\\n")
            print(f"{name}: {target} options={options} modes={modes} "
                  f"fallbacks={len(role['fallbacks'])} source={role['source']}{suffix}")


try:
    main()
except (OSError, ValueError) as error:
    file = re.sub(r"[\r\n]+", " ", error_file)
    detail = re.sub(r"[\r\n]+", " ", str(error))
    print(f"MODELS=invalid file={file} detail={detail}")
    sys.exit(1)
PYTHON
else
    printf '%s\n' 'resolve-models.sh requires node or python3.' >&2
    exit 1
fi
