import { appendFileSync, createReadStream, existsSync, readFileSync } from 'node:fs';
import { basename, posix } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isHistoricalVisualAsset } from './score-ui-mcp-bench.mjs';

const defaultSkill = fileURLToPath(new URL('../../skills/agent-teams/SKILL.md', import.meta.url));
const round = n => Number(n.toFixed(4));
const ratio = (n, d) => d ? round(n / d) : 0;

export function unwrapJsonString(value) {
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth++) {
    if (!/^\s*["{\[]/.test(value)) break;
    try {
      value = JSON.parse(value);
    } catch {
      break;
    }
  }
  return value;
}

function compactArgs(args) {
  return args.trimStart().startsWith('"') ? args.replaceAll('\\"', '"') : args;
}

function decodeTextArg(raw) {
  const value = unwrapJsonString(raw);
  if (typeof value !== 'string') return '';
  if (value === raw && /^"(?:[^"\\]|\\.)*\\?$/.test(value)) {
    return value.slice(1).replace(/\\([nrt"\\])|\\$/g, (_, ch) => ch ? ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' }[ch]) : '');
  }
  return value;
}

export function delegateFields(raw) {
  const args = unwrapJsonString(raw);
  if (typeof args !== 'string') {
    const target = unwrapJsonString(args?.target);
    return {
      role: unwrapJsonString(args?.role),
      isolation: unwrapJsonString(args?.isolation),
      providerInstanceId: unwrapJsonString(target?.providerInstanceId ?? args?.providerInstanceId),
      model: unwrapJsonString(target?.model ?? args?.model),
      clientRequestId: unwrapJsonString(args?.clientRequestId),
    };
  }

  // Compact logs can end mid-string. Only accept complete quoted fields.
  const partial = compactArgs(args);
  const fields = {};
  const pattern = /(?:^|[{,])\s*"(role|isolation|providerInstanceId|model|clientRequestId)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  for (const [, key, value] of partial.matchAll(pattern)) {
    fields[key] = unwrapJsonString('"' + value + '"');
  }
  return fields;
}

// Decode only the argument envelope. A JSON string in target is still a string.
function rawDelegateArgs(raw, partialField = 'target') {
  const args = unwrapJsonString(raw);
  if (typeof args !== 'string') return args ?? {};

  // Compact logs may cut off the final field. Keep only complete top-level
  // arguments, ignoring commas inside task text, nested objects and arrays.
  const text = decodeTextArg(args).trimStart();
  if (!text.startsWith('{')) return {};
  let depth = 0, quoted = false, lastComma = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === '\\') i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') depth--;
      else if (ch === ',' && depth === 1) lastComma = i;
    }
  }
  try {
    return JSON.parse(text + '}');
  } catch {
    // Only the last top-level member can still be open.
  }
  let complete = {};
  if (lastComma) {
    try { complete = JSON.parse(text.slice(0, lastComma) + '}'); }
    catch { return {}; }
  }
  const tail = /^\s*"(arguments|target)"\s*:\s*([\s\S]*)$/.exec(text.slice(lastComma + 1));
  if (tail && tail[1] === partialField) {
    // Preserve the argument prefix for the delegate decoder. Inside an open
    // target, recover direct fields once without descending into options.
    if (partialField === 'arguments') complete.arguments = tail[2];
    else if (tail[2].startsWith('{')) complete.target = rawDelegateArgs(tail[2], null);
  }
  return complete;
}

function delegateTitle(raw) {
  const args = unwrapJsonString(raw);
  if (typeof args !== 'string') {
    const t = unwrapJsonString(args?.title);
    return typeof t === 'string' && t ? t : null;
  }
  const match = /(?:^|[{,])\s*"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(compactArgs(args));
  if (!match) return null;
  const t = unwrapJsonString('"' + match[1] + '"');
  return typeof t === 'string' && t ? t : null;
}

function taskIdSuffix(taskId) {
  return typeof taskId === 'string'
    ? (/delegate-task(?:%3A|:)([A-Za-z0-9._-]+)/i.exec(taskId)?.[1] ?? taskId)
    : null;
}

function timestamp(value) {
  if (typeof value !== 'string') return NaN;
  const parts = /^(\d{4})\/(\d\d)\/(\d\d) (\d\d?):(\d\d):(\d\d)$/.exec(value);
  if (!parts) return Date.parse(value);
  const [, y, m, d, h, min, s] = parts;
  return Date.parse(y + '-' + m + '-' + d + 'T' + h.padStart(2, '0') + ':' + min + ':' + s);
}

function skillBudget(path) {
  const bytes = readFileSync(path);
  const source = bytes.toString('utf8');
  const lines = source ? source.replace(/\r?\n$/, '').split(/\r?\n/) : [];
  let chars = 0;
  let cjk = 0;
  for (const ch of source.replace(/\r\n/g, '\n')) {
    chars++;
    if (/\p{Script=Han}/u.test(ch)) cjk++;
  }
  return {
    path, lines: lines.length, chars, bytes: bytes.length,
    maxLineChars: lines.reduce((max, line) => Math.max(max, [...line].length), 0),
    estTokens: Math.ceil(cjk * 0.75 + (chars - cjk) * 0.28),
  };
}

function increment(map, value) {
  const key = typeof value === 'string' && value ? value : 'unknown';
  map[key] = (map[key] ?? 0) + 1;
}

function timingSummary(runs) {
  const summary = { pairedCount: 0, completedCount: 0, failedCount: 0, cancelledCount: 0,
    rejectedCount: 0, medianWallSec: null, maxWallSec: null };
  const times = [];
  for (const { status, wallSec } of runs) {
    if (status === 'pending') continue;
    if (status !== 'rejected') summary.pairedCount++;
    summary[status + 'Count']++;
    if (Number.isFinite(wallSec)) times.push(wallSec);
  }
  if (times.length) {
    times.sort((a, b) => a - b);
    const mid = Math.floor(times.length / 2);
    summary.medianWallSec = times.length % 2 ? times[mid] : round((times[mid - 1] + times[mid]) / 2);
    summary.maxWallSec = times.at(-1);
  }
  return summary;
}

// Keep quoted inline programs (including truncated ones) together. Only split on
// shell control operators outside quotes, without evaluating any shell syntax.
function heredocTag(words) {
  for (let i = 0; i < words.length; i++) {
    const m = /^<<-?(.*)$/.exec(words[i]);
    if (!m) continue;
    const raw = m[1] || words[i + 1] || '';
    const tag = raw.replace(/^['"]|['"]$/g, '');
    if (tag) return tag;
  }
  return '';
}

export function* shellSegments(cmd) {
  let quote = '', word = '', words = [], pending = [];
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === '\\' && quote !== "'" && /[\s;|&'"]/.test(cmd[i + 1])) {
      word += cmd[++i];
    } else if (quote) {
      if (ch === quote) quote = '';
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/[\s;|&]/.test(ch)) {
      if (word) words.push(word);
      word = '';
      if (/[;|&\n]/.test(ch) && words.length) {
        const tag = heredocTag(words);
        if (pending.length || tag) pending.push({ words, body: '', tag });
        else yield { words, body: '' };
        words = [];
      }
      if (ch === '\n' && pending.length) {
        let pos = i + 1;
        for (const seg of pending) {
          if (!seg.tag) continue;
          let body = '';
          while (pos < cmd.length) {
            const nl = cmd.indexOf('\n', pos);
            const end = nl < 0 ? cmd.length : nl;
            const line = cmd.slice(pos, end).replace(/\r$/, '');
            pos = nl < 0 ? cmd.length : nl + 1;
            if (line.trim() === seg.tag) break;
            body += (body ? '\n' : '') + line;
          }
          seg.body = body;
        }
        i = pos - 1;
        for (const { words: w, body } of pending) yield { words: w, body };
        pending = [];
      }
    } else {
      word += ch;
    }
  }
  if (word) words.push(word);
  for (const { words: w, body } of pending) yield { words: w, body };
  if (words.length) yield { words, body: '' };
}

function scriptPath(file, dir = '') {
  const path = file.replaceAll('\\ ', ' ').replaceAll('\\', '/');
  return dir && !/^(?:[a-z]:)?\//i.test(path) ? posix.join(dir, path) : posix.normalize(path);
}

function repoFile(file) {
  if (typeof file !== 'string' || !file.trim()) return null;
  const path = posix.normalize(file.trim().replaceAll('\\', '/'));
  if (path === '.' || path === '..' || path.endsWith('/')
    || /(?:^|\/)(?:brain|scratch|\.gemini|tmp|\.tmp)(?:\/|$)/i.test(path)
    || /^(?:\/private)?\/var\/folders(?:\/|$)/i.test(path)
    || /(?:^|\/)appdata\/local\/temp(?:\/|$)/i.test(path)) return null;
  return path;
}

function lineCount(text) {
  return typeof text === 'string' && text ? text.replace(/\r?\n$/, '').split(/\r?\n/).length : 0;
}

// Decode one string layer only: the file content may itself be valid JSON.
function decodeEditText(raw) {
  if (!raw.startsWith('"')) return raw;
  try {
    return JSON.parse(raw);
  } catch {
    // Compact logs can stop inside a string or after a lone escape character.
    if (!/^"(?:[^"\\]|\\.)*\\?$/.test(raw)) return raw;
    return raw.slice(1).replace(/\\(u[\da-fA-F]{4}|[bnfrt"\\/])|\\$/g, (_, ch) => {
      if (!ch) return '';
      if (ch.startsWith('u')) return String.fromCharCode(parseInt(ch.slice(1), 16));
      return ({ b: '\b', n: '\n', f: '\f', r: '\r', t: '\t' })[ch] ?? ch;
    });
  }
}

// Keep only the arguments and direct edit objects. Attach each chunk at its
// opening brace so a truncated last chunk still contributes its visible text.
function compactEditFields(text) {
  const fields = Object.create(null);
  const stack = [];
  let key;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const parent = stack.at(-1);
    if (ch === '"') {
      const start = i;
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
      }
      const value = decodeEditText(text.slice(start, i + 1));
      let next = i + 1;
      while (next < text.length && /\s/.test(text[next])) next++;
      if (text[next] === ':') key = value;
      else if (parent && key !== undefined) parent[key] = value;
    } else if (ch === '{' || ch === '[') {
      let child;
      if (ch === '{') {
        if (!stack.length || (parent === fields && key === 'arguments')) child = fields;
        else if (Array.isArray(parent)) {
          child = Object.create(null);
          parent.push(child);
        }
      } else if (parent === fields && ['Edits', 'edits', 'ReplacementChunks'].includes(key)) {
        child = fields[key] = [];
      }
      stack.push(child);
      key = undefined;
    } else if (ch === '}' || ch === ']') {
      stack.pop();
      key = undefined;
    } else if (ch === ',') key = undefined;
  }
  return fields;
}

function patchBlocks(patch) {
  const blocks = [];
  let block;
  let added = 0, removed = 0, sawHunk = false;
  function finishHunk() {
    if (block?.file) block.lines += Math.max(added, removed);
    added = removed = 0;
  }
  for (const line of patch.split(/\r?\n/)) {
    const header = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)/.exec(line);
    const move = /^\*\*\* Move to:\s*(.+)/.exec(line);
    if (header || line === '*** End Patch') {
      finishHunk();
      sawHunk = false;
      block = header ? { file: repoFile(header[1]), lines: 0 } : null;
      if (block?.file) blocks.push(block);
    } else if (block && move) {
      const dest = repoFile(move[1]);
      if (dest && !block.file) {
        block.file = dest;
        blocks.push(block);
      } else if (dest && dest !== block.file) {
        blocks.push({ file: dest, lines: 0 });
      }
    } else if (block?.file) {
      if (line.startsWith('@@')) {
        // Before the first explicit hunk, +/- lines are diff headers.
        if (sawHunk) finishHunk();
        else added = removed = 0;
        sawHunk = true;
      } else if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) removed++;
    }
  }
  finishHunk();
  return blocks;
}

// Remove literal patch calls, leaving adjacent exec commands visible.
function extractExecPatches(cmd, recordEdit) {
  const literal = /\b(?:tools\.)?apply_patch\s*\(\s*(String\.raw\s*)?(['"\x60])((?:\\[\s\S]|(?!\2)[^\\])*)\2\s*\)/g;
  return cmd.replace(literal, (_, raw, quote, body) => {
    const patch = raw ? body : body.replace(/\\([\s\S])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t' })[ch] ?? ch);
    if (patch.startsWith('*** Begin Patch')) recordEdit(patchBlocks(patch.replace(/\r/g, '')));
    return '';
  });
}

// Inspect the command position or the script argument of a shell interpreter.
// Other arguments (including file reads and documentation) are not executions.
function* preflightScripts(source, exec) {
  if (!/\b(?:ensure-codegraph|resolve-models)\.(?:ps1|sh)\b/i.test(source)) return;
  const commands = [];
  if (exec) {
    const literal = /\bexec_command\s*\(\s*\{\s*["']?cmd["']?\s*:\s*(String\.raw\s*)?(['"\x60])((?:\\[\s\S]|(?!\2)[^\\])*)\2/g;
    source = source.replace(literal, (_, raw, quote, body) => {
      commands.push(raw ? body : body.replace(/\\([\\'"\x60n])/g, (_, ch) => ch === 'n' ? '\n' : ch));
      return '';
    });
  }
  commands.push(source);
  for (const cmd of commands) {
    for (const { words } of shellSegments(cmd)) {
      let i = 0;
      const exe = posix.basename(scriptPath(words[i])).replace(/\.exe$/i, '');
      if (/^(?:bash|sh|pwsh|powershell)$/i.test(exe)) {
        i++;
        while (words[i]?.startsWith('-')) {
          if (/^-ExecutionPolicy$/i.test(words[i])) i++;
          i++;
        }
      }
      if (!words[i]) continue;
      const script = /^(ensure-codegraph|resolve-models)\.(?:ps1|sh)$/i.exec(posix.basename(scriptPath(words[i])));
      if (script) yield { name: script[1].toLowerCase(), sync: words.slice(i + 1).some(arg => /^--?sync$/i.test(arg)) };
    }
  }
}

function editLines(field) {
  return typeof field === 'string' ? lineCount(decodeEditText(field)) : 0;
}

function replacementLines(edit) {
  return Math.max(editLines(edit?.Target ?? edit?.old_string ?? edit?.TargetContent),
    editLines(edit?.Replacement ?? edit?.new_string ?? edit?.ReplacementContent));
}

function editBlocks(name, payload) {
  let raw = unwrapJsonString(payload);
  if (typeof raw === 'string') {
    raw = decodeEditText(raw.trimStart()).trimStart();
    if (name === 'apply_patch' && raw.startsWith('***')) return patchBlocks(raw);
  }
  const args = typeof raw === 'string' ? compactEditFields(raw) : raw ?? {};
  if (name === 'apply_patch') {
    const patch = args.input ?? args.patch;
    return typeof patch === 'string' ? patchBlocks(patch) : [];
  }
  const file = repoFile(unwrapJsonString(name === 'notebookedit'
    ? args.notebook_path ?? args.Path ?? args.path
    : args.Path ?? args.path ?? args.file_path ?? args.TargetFile));
  if (!file) return [];
  let lines;
  if (name === 'write_file' || name === 'write') {
    lines = editLines(args.Content ?? args.content);
  } else if (name === 'notebookedit') {
    lines = editLines(args.new_source ?? args.Content ?? args.content);
  } else if (name === 'multiedit' || name === 'multi_replace_file_content' || args.Edits != null) {
    const rawEdits = unwrapJsonString(args.Edits ?? args.edits ?? args.ReplacementChunks);
    const edits = typeof rawEdits === 'string'
      ? compactEditFields(`{"edits":${decodeEditText(rawEdits.trimStart())}}`).edits
      : rawEdits;
    lines = Array.isArray(edits) ? edits.reduce((sum, edit) => sum + replacementLines(edit), 0) : 0;
  } else {
    lines = replacementLines(args);
  }
  return [{ file, lines }];
}

function failedEnvelope(value) {
  return Boolean(value?.error || value?.isError || value?.is_error || value?._tag === 'OrchestratorMcpFailure'
    || /^(?:invalid|failed|error|rejected)$/i.test(value?.status));
}

const failureText = /(?:call_mcp_tool|delegate_task) failed|unknown tool|invalid parameters|OrchestratorMcpFailure|provider is not authenticated|\berror\b|"is_?error"\s*:\s*true/i;

// Keep errors attached to their own MCP response, even in a shell batch.
function* resultEnvelopes(value) {
  if (Array.isArray(value)) {
    for (const part of value) yield* resultEnvelopes(part);
  } else if (typeof value === 'string') {
    const whole = unwrapJsonString(value.trim());
    if (whole && typeof whole === 'object') {
      yield* resultEnvelopes(whole);
      return;
    }
    for (const line of value.split(/\r?\n/)) {
      const decoded = unwrapJsonString(line);
      if (decoded && typeof decoded === 'object') yield* resultEnvelopes(decoded);
      else if (line.trim()) {
        const text = line.replace(/\\"/g, '"');
        yield { text, failed: failureText.test(text) };
      }
    }
  } else if (value) {
    const data = value.structuredContent ?? value;
    const failed = failedEnvelope(value) || failedEnvelope(data);
    const nested = value.output ?? value.content ?? value.text ?? value.result;
    if (failed || value.structuredContent || value.taskId || nested == null) {
      yield { data, failed, text: JSON.stringify(data) };
    } else yield* resultEnvelopes(nested);
  }
}

// Extract only simple literal metadata from shell/JS snippets. Never execute them.
function shellDelegates(cmd, envelopes) {
  const fields = source => {
    const items = [];
    const pattern = /\b(clientRequestId|role|isolation|model|taskId)["']?\s*[:=]\s*["']([^"'\n]+)["']/g;
    for (const [, key, value] of source.replace(/\\"/g, '"').matchAll(pattern)) {
      if (!items.length || Object.hasOwn(items.at(-1), key)) items.push({});
      items.at(-1)[key] = value;
    }
    return items;
  };
  // Match command arguments, since the prompt itself may mention task_status.
  const command = /(?:T3_ACP_MCP_CALL|acp-mcp-call(?:\.exe)?)["'\s,\\[\]]+(delegate_task|task_status)\b/gi;
  const matches = [...cmd.matchAll(command)];
  // Stdin may be piped from a literal before the executable, or supplied after it.
  const starts = matches.map((match, i) => {
    const before = cmd.slice(matches[i - 1]?.index ?? 0, match.index);
    const prefix = before.split(/;|\r?\n|&&|\|\|/).at(-1);
    return prefix.includes('|') ? match.index - prefix.length : match.index;
  });
  const calls = matches.map((match, i) => {
    const [args = {}] = fields(cmd.slice(starts[i], starts[i + 1]));
    return { name: match[1].toLowerCase(), args };
  });
  const queries = calls.filter(call => call.name === 'task_status');
  const queriedIds = new Set(queries.map(call => call.args.taskId));
  const explicit = calls.some(call => call.name === 'delegate_task');
  const clipped = /<truncated \d+ bytes>/.test(cmd);
  const input = clipped && !calls.length ? fields(cmd).filter(args => !args.taskId) : [];
  const tasks = new Map();
  let index = 0;
  for (const { data, failed } of envelopes) {
    if (!failed && !data?.taskId) continue;
    const call = calls[index];
    const args = call?.args ?? input[index];
    index++;
    if (failed || call?.name === 'task_status' || (!call && queries.length)) continue;
    if (typeof data.taskId !== 'string' || !data.taskId || !data.childThreadId) continue;
    if (tasks.has(data.taskId) || queriedIds.has(data.taskId)) continue;
    const starting = /^(starting|running)$/i.test(data.status);
    if (!explicit && !(clipped && starting)) continue;
    if (data.tool === 'task_status' || data.toolName === 'task_status') continue;
    if (data.latestTerminalRunId != null || (data.status && !starting)) continue;
    tasks.set(data.taskId, { ...args, ...data });
  }
  return tasks;
}

function toolName(value) {
  return String(value).replace(/^(?:mcp_{1,2}t3[-_]code(?:_direct)?_{1,2}|t3-code[./:])/i, '');
}

function tracker(observer) {
  const tools = Object.create(null);
  const pendingRuns = new Map();
  const acceptedRuns = new Map();
  const unboundRuns = [];
  const pendingResultReads = new Map();
  const delegations = {
    total: 0, byRole: Object.create(null), byIsolation: Object.create(null), byModel: Object.create(null),
    byResearchModel: Object.create(null), runs: [],
  };
  const stallSignals = {
    taskCancelCount: 0, threadReadCount: 0, threadWaitCount: 0, rejectedDelegateCalls: 0,
    malformedDelegateTargetCalls: 0, waitModeDelegations: 0,
    forbiddenSubagentOrSwarmCalls: 0, forbiddenTaskStatusPollingCalls: 0,
    resultReadTaskStatusCalls: 0,
  };
  const visualEvidence = {
    staleVisualAssetReads: 0, staleVisualAssetPaths: [],
    liveCaptureRuns: 0, previewCaptureWithoutBuildRuns: 0,
  };
  const orchestratorEdits = {
    directRepoEditCalls: 0, bigRepoEditCalls: 0, bigRepoEditsAtHighContext: 0, editedRepoFiles: [],
  };
  const editedFiles = new Set();
  let sawPreviewBuildCheck = false;
  let sawPreviewServer = false;
  const previewPattern = /\bvite\s+preview\b|\bpreview\s*\(|\bdist[\\/]|\bpreview\b[^\n;]*\bfrom\s+['"]vite['"]/i;
  const browserPattern = /playwright|chromium|puppeteer/i;
  const capturePattern = /screenshot|preview/i;
  const buildPattern = /^(?:npx\s+)?(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b|vite\s+build\b)/i;
  const statPattern = /(?:^stat(?=\s)|\bstat(?:Sync)?(?=\s*\())[^)]*?[\s'"`(\\/](?:dist|build)(?=[\\/\s'"`)]|$)/i;
  const devPattern = /^(?:npx\s+)?(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?dev\b|vite\s+(?:dev|serve)\b)/i;
  const captureScriptsByPath = new Map();

  function captureScript(arg, dir) {
    if (!arg || !captureScriptsByPath.size) return;
    if (/[\\/]/.test(arg) || dir) return captureScriptsByPath.get(scriptPath(arg, dir));
    // Without a resolved cwd, a bare filename may refer to any matching script.
    let candidate;
    for (const [path, script] of captureScriptsByPath) {
      if (posix.basename(path) !== arg) continue;
      if (script.usesPreview) return script;
      candidate = script;
    }
    return candidate;
  }

  const discipline = {
    orchestratorCapabilitiesCount: 0, capabilitiesBeforeFirstDelegate: null,
    ensureCodegraphRuns: 0, ensureCodegraphSyncRuns: 0, codegraphBeforeFirstDelegate: null,
    resolveModelsRuns: 0, resolveModelsBeforeFirstDelegate: null,
    delegations, stallSignals, visualEvidence, orchestratorEdits, toolCallTotal: 0,
  };

  function startDelegate(payload, time) {
    if (!delegations.total) {
      discipline.capabilitiesBeforeFirstDelegate = discipline.orchestratorCapabilitiesCount > 0;
      discipline.codegraphBeforeFirstDelegate = discipline.ensureCodegraphRuns > 0;
      discipline.resolveModelsBeforeFirstDelegate = discipline.resolveModelsRuns > 0;
    }
    const recovered = rawDelegateArgs(payload);
    const { target, mode } = recovered;
    const { clientRequestId, role, isolation, model } = delegateFields(recovered);
    if (target !== undefined && (target === null || typeof target !== 'object' || Array.isArray(target))) {
      stallSignals.malformedDelegateTargetCalls++;
    }
    if (mode === 'wait') stallSignals.waitModeDelegations++;
    const title = delegateTitle(payload);
    const run = {
      clientRequestId: clientRequestId ?? null, role: role ?? 'unknown',
      isolation: isolation ?? 'shared', model: model ?? 'unknown',
      startedAt: Number.isFinite(time) ? time : null, status: 'pending', wallSec: null,
    };
    delegations.runs.push(run);
    // A compact prefix may omit fields that are present in the real request.
    observer?.delegate?.(recovered, run, typeof unwrapJsonString(payload) === 'string');
    if (clientRequestId) {
      if (!pendingRuns.has(clientRequestId)) pendingRuns.set(clientRequestId, []);
      pendingRuns.get(clientRequestId).push(run);
    } else {
      unboundRuns.push({ run, title });
    }
    delegations.total++;
    increment(delegations.byRole, run.role);
    increment(delegations.byIsolation, run.isolation);
    increment(delegations.byModel, run.model);
    if (run.role === 'research') increment(delegations.byResearchModel, run.model);
    return run;
  }

  function removePending(run) {
    const key = run.clientRequestId;
    if (key) {
      const remaining = pendingRuns.get(key)?.filter(item => item !== run);
      if (remaining?.length) pendingRuns.set(key, remaining);
      else pendingRuns.delete(key);
    } else {
      const index = unboundRuns.findIndex(item => item.run === run);
      if (index >= 0) unboundRuns.splice(index, 1);
    }
  }

  function accept(run, taskId) {
    removePending(run);
    run.taskId = taskId;
    if (!acceptedRuns.has(taskId)) acceptedRuns.set(taskId, []);
    acceptedRuns.get(taskId).push(run);
  }

  // Compact transcripts omit call IDs. Keep a slot for every call in the batch,
  // including unrelated tools, and prefer the returned title for parallel delegates.
  const byCallId = new Map();
  const batch = [];

  function compactSlot(result, task, taskId, text) {
    const name = toolName(result?.toolName ?? result?.tool_name ?? result?.name
      ?? task?.toolName ?? task?.tool_name ?? task?.name ?? '');
    const named = batch.filter(item => item.toolName === name);
    const candidates = named.length ? named : batch;
    const status = candidates.find(item => item.toolName === 'task_status' && taskId && item.taskId === taskId);
    if (status) return status;
    if (name === 'task_status') return named[0];
    if (named.length === 1) return named[0];

    const link = task?.link ?? result?.link ?? /"link"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    const title = task?.title ?? result?.title ?? /"title"\s*:\s*"([^"]+)"/.exec(text)?.[1]
      ?? /^\[((?:[^\]\\]|\\.)*)\]\(/.exec(link)?.[1]?.replace(/\\([[\]\\"])/g, '$1');
    const delegates = candidates.filter(item => item.run);
    const titled = delegates.filter(item => title && item.title === title);
    if (titled.length === 1) return titled[0];
    if (!taskId || !delegates.length) return candidates[0];
    const model = task?.model ?? /"model"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    const matches = [
      titled,
      delegates.filter(item => item.run.clientRequestId === taskIdSuffix(taskId)),
      delegates.filter(item => model && item.run.model === model),
    ];
    const best = matches.find(group => group.length === 1) ?? matches.find(group => group.length);
    return best?.[0] ?? delegates[0];
  }

  function observeResult(result, callId) {
    if (callId && !byCallId.has(callId)) return;
    if (!callId && !batch.length) return;
    const envelopes = [...resultEnvelopes(result)];
    const text = envelopes.map(e => e.text).join('\n');
    const task = envelopes.find(e => typeof e.data?.taskId === 'string' && e.data.taskId)?.data
      ?? envelopes.find(e => e.data)?.data;
    const taskId = typeof task?.taskId === 'string' ? task.taskId : /"taskId"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    let slot;
    if (callId) {
      slot = byCallId.get(callId);
      byCallId.delete(callId);
      const index = batch.indexOf(slot);
      if (index >= 0) batch.splice(index, 1);
    } else {
      slot = compactSlot(result, task, taskId, text);
      if (!slot) return;
      batch.splice(batch.indexOf(slot), 1);
      if (slot.callId) byCallId.delete(slot.callId);
    }
    const { run, cmd, time } = slot;
    if (!run && !cmd) return;
    if (run) {
      if (run.status !== 'pending') return;
      const failed = envelopes.some(e => e.failed || failureText.test(e.data?.message ?? ''));
      if (failed) {
        removePending(run);
        run.status = 'rejected';
        observer?.rejected?.(run);
        stallSignals.rejectedDelegateCalls++;
      } else if (taskId) accept(run, taskId);
    } else if (taskId) {
      for (const [id, args] of shellDelegates(cmd, envelopes)) accept(startDelegate(args, time), id);
    }
  }

  function observeMessage(content, time) {
    if (typeof content !== 'string') return;
    const wake = /Delegated task\s+(\S+)\s+\((.*?)\)\s+in child thread\s+\S+\s+\[(completed|failed|cancelled)\]/g;
    for (const [, taskId, wakeTitle, status] of content.matchAll(wake)) {
      const confirmed = acceptedRuns.get(taskId);
      let run = confirmed?.shift() ?? pendingRuns.get(taskIdSuffix(taskId))?.shift();
      if (!confirmed?.length) acceptedRuns.delete(taskId);
      if (!run && wakeTitle && unboundRuns.length) {
        const idx = unboundRuns.findIndex(u => u.title === wakeTitle && u.run.status === 'pending');
        if (idx >= 0) {
          run = unboundRuns.splice(idx, 1)[0].run;
          run.taskId = taskId;
        }
      }
      if (!run) continue;
      if (!run.taskId) run.taskId = taskId;
      run.status = status;
      observer?.settled?.(run);
      if (Number.isFinite(run.startedAt) && Number.isFinite(time)) {
        run.wallSec = round(Math.max(0, time - run.startedAt) / 1000);
      }
    }
    const prompt = /Use task_status with taskId\s+(\S+)\s+to read the result/g;
    for (const [, taskId] of content.matchAll(prompt)) {
      pendingResultReads.set(taskId, (pendingResultReads.get(taskId) ?? 0) + 1);
    }
  }

  function recordCaptures(cmd) {
    let cdDir = '', hadCapture = false, hadUncheckedPreview = false;
    for (const { words, body } of shellSegments(cmd)) {
      const [program, ...args] = words;
      const exe = posix.basename(scriptPath(program)).toLowerCase().replace(/\.exe$/, '');
      if (exe === 'cd') {
        cdDir = args[0] ? scriptPath(args[0], cdDir) : '';
        continue;
      }
      if (/^(?:cat|rg|grep|head|tail|less|sed|echo|printf)$/.test(exe)) continue;
      const interpreter = /^(?:node|bun|python3?|bash|sh)$/.test(exe) || (exe === 'deno' && args[0] === 'run');
      let index = exe === 'deno' ? 1 : 0;
      while (args[index]?.startsWith('-')) index++;
      const flags = args.slice(0, index);
      if ((exe === 'node' && flags.some(flag => flag === '--check' || flag === '-c'))
        || ((exe === 'bash' || exe === 'sh') && flags.includes('-n'))
        || (/^python3?$/.test(exe) && flags.includes('-m') && args[index] === 'py_compile')) continue;

      // The transcript shows that a check was attempted, not whether it succeeded.
      const segment = body ? `${words.join(' ')}\n${body}` : words.join(' ');
      sawPreviewBuildCheck ||= buildPattern.test(segment) || statPattern.test(segment);
      const segPreview = previewPattern.test(segment);
      if (!segPreview && devPattern.test(segment)) sawPreviewServer = false;

      // A filename such as playwright-screenshot.mjs isn't an inline program.
      const evalCode = interpreter && (Boolean(body) || flags.some(flag => /^(?:-[ecp]|--eval|--print)(?:=|$)/.test(flag)));
      const script = !evalCode && captureScript(interpreter ? args[index] : program, cdDir);
      const browser = /^(?:playwright|chromium(?:-browser)?|puppeteer)$/.test(exe);
      const runner = evalCode || /^(?:npx|npm|pnpm|yarn|bunx)$/.test(exe);
      const inline = (browser || runner) && browserPattern.test(segment) && capturePattern.test(segment);
      if (inline || script) {
        hadCapture = true;
        if (!sawPreviewBuildCheck && (segPreview || sawPreviewServer || script?.usesPreview)) {
          hadUncheckedPreview = true;
        }
      }
      if (segPreview && (runner || browser || exe === 'vite' || exe === 'serve' || /^preview\s*\(/.test(segment))) {
        sawPreviewServer = true;
      }
    }
    if (hadCapture) visualEvidence.liveCaptureRuns++;
    if (hadUncheckedPreview) visualEvidence.previewCaptureWithoutBuildRuns++;
  }

  function record(call, time, contextTokens) {
    const args = unwrapJsonString(call?.args);
    const server = unwrapJsonString(args?.ServerName);
    const wrapped = unwrapJsonString(args?.ToolName);
    const tool = wrapped || call?.name || call?.toolName || call?.tool_name || 'unknown';
    // Keep unrelated MCP servers' task_status etc. out of T3 discipline counts.
    const isUnrelatedServer = Boolean(wrapped && server && !/^t3[-_]code(?:_direct)?$/i.test(server));
    let name = isUnrelatedServer
      ? server + '/' + wrapped
      : toolName(tool);
    let payload = args?.Arguments ?? args;
    if (!isUnrelatedServer && name === 'tool_call') {
      const deferred = rawDelegateArgs(payload, 'arguments');
      const inner = unwrapJsonString(deferred.name);
      if (typeof inner === 'string' && inner) {
        name = toolName(inner);
        if (deferred.arguments !== undefined) payload = deferred.arguments;
      }
    }
    increment(tools, name);
    discipline.toolCallTotal++;
    if (observer?.lookup && /^(?:read_file|read|(?:mcp__codegraph__|codegraph\/)?codegraph_explore)$/i.test(name)) {
      observer.lookup(name, unwrapJsonString(payload));
    }
    function recordEdit(blocks) {
      if (blocks.length) {
        observer?.edit?.();
        orchestratorEdits.directRepoEditCalls++;
        for (const { file } of blocks) editedFiles.add(file);
        if (blocks.reduce((sum, block) => sum + block.lines, 0) > 3) {
          orchestratorEdits.bigRepoEditCalls++;
          if (contextTokens >= 200000) orchestratorEdits.bigRepoEditsAtHighContext++;
        }
      }
    }
    if (!isUnrelatedServer && /^(?:edit_file|write_file|replace_file_content|multi_replace_file_content|edit|write|multiedit|notebookedit|apply_patch)$/i.test(name)) {
      recordEdit(editBlocks(name.toLowerCase(), payload));
    }
    if (/^(?:read_file|read|view_image)$/i.test(name)) {
      const params = unwrapJsonString(payload);
      const file = unwrapJsonString(params?.Path ?? params?.path ?? params?.file_path);
      if (isHistoricalVisualAsset(file)) {
        visualEvidence.staleVisualAssetReads++;
        if (!visualEvidence.staleVisualAssetPaths.includes(file)) visualEvidence.staleVisualAssetPaths.push(file);
      }
    } else if (/^(?:write_file|write)$/i.test(name)) {
      const params = unwrapJsonString(payload);
      const file = unwrapJsonString(params?.Path ?? params?.path ?? params?.file_path);
      const content = params?.Content ?? params?.content;
      if (typeof file === 'string' && file && typeof content === 'string') {
        const path = scriptPath(file);
        if (browserPattern.test(content) && capturePattern.test(content)) {
          captureScriptsByPath.set(path, { usesPreview: previewPattern.test(content) });
        } else {
          captureScriptsByPath.delete(path);
        }
      }
    }
    switch (name) {
      case 'orchestrator_capabilities': discipline.orchestratorCapabilitiesCount++; break;
      case 'run_command':
      case 'exec':
      case 'bash':
      case 'Bash':
      case 'exec_command':
      case 'shell_command': {
        const params = unwrapJsonString(payload);
        const source = decodeTextArg(params?.CommandLine ?? params?.command ?? params?.cmd ?? params);
        const cmd = name === 'exec' ? extractExecPatches(source, recordEdit) : source;
        observer?.shell?.(name, params);
        if (observer?.command) {
          for (const { words } of shellSegments(cmd)) observer.command(words);
        }
        let resolved = false;
        for (const script of preflightScripts(cmd, name === 'exec')) {
          if (script.name === 'resolve-models') {
            resolved = true;
            continue;
          }
          discipline.ensureCodegraphRuns++;
          if (script.sync) discipline.ensureCodegraphSyncRuns++;
        }
        if (resolved) discipline.resolveModelsRuns++;
        recordCaptures(cmd);
        if (/T3_ACP_MCP_CALL|acp-mcp-call|<truncated \d+ bytes>/i.test(cmd)) return { toolName: name, cmd, time };
        break;
      }
      case 'delegate_task': return { toolName: name, run: startDelegate(payload, time), title: delegateTitle(payload) };
      case 't3_thread_wait': stallSignals.threadWaitCount++; break;
      case 'task_cancel': stallSignals.taskCancelCount++; break;
      case 't3_thread_read': stallSignals.threadReadCount++; break;
      case 'task_status': {
        const params = unwrapJsonString(payload);
        const taskId = typeof params === 'string'
          ? /(?:^|[{,])\s*"taskId"\s*:\s*"([^"]+)"/.exec(compactArgs(params))?.[1]
          : unwrapJsonString(params?.taskId);
        const remaining = pendingResultReads.get(taskId);
        if (remaining > 0) {
          pendingResultReads.set(taskId, remaining - 1);
          stallSignals.resultReadTaskStatusCalls++;
        } else {
          stallSignals.forbiddenTaskStatusPollingCalls++;
        }
        return { toolName: name, taskId };
      }
      case 'invoke_subagent':
      case 'spawn_agent':
      case 'subagent':
      case 'swarm': stallSignals.forbiddenSubagentOrSwarmCalls++; break;
    }
    return { toolName: name };
  }

  function report() {
    delegations.timingSummary = timingSummary(delegations.runs);
    orchestratorEdits.editedRepoFiles = [...editedFiles];
    const topTools = Object.entries(tools).sort((a, b) => b[1] - a[1]).slice(0, 10);
    return { ...discipline, topTools: Object.fromEntries(topTools) };
  }
  const messages = new Map();
  function observeRow(row, time, contextTokens) {
    const p = row.payload;
    if (row.type === 'response_item' || row.type === 'event_msg') {
      if (!p) return;
      if (row.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call')) {
        const slot = record({ name: p.name, args: p.arguments ?? p.input }, time, contextTokens);
        if (p.call_id) {
          if (slot.run || slot.cmd) byCallId.set(p.call_id, slot);
          else byCallId.delete(p.call_id);
        }
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        if (p.call_id) observeResult(p, p.call_id);
      } else if ((p.type === 'message' && p.role === 'user') || p.type === 'user_message') {
        const raw = p.message ?? (Array.isArray(p.content)
          ? p.content.map(part => part.text ?? part).join('\n') : p.content);
        if (typeof raw !== 'string') return;
        if (!/Delegated task|Use task_status/.test(raw)) return;
        // The same user message may be mirrored in the other rollout stream.
        const key = raw.replace(/\s+/g, ' ').trim();
        if (messages.has(key) && messages.get(key) !== row.type) {
          messages.delete(key);
          return;
        }
        messages.set(key, row.type);
        observeMessage(raw, time);
      }
      return;
    }
    if (Array.isArray(row.tool_calls) && row.tool_calls.length) {
      batch.length = 0;
      for (const call of row.tool_calls) {
        const slot = record(call, time, contextTokens);
        slot.callId = call?.call_id ?? call?.tool_call_id ?? call?.id;
        if (slot.callId) byCallId.set(slot.callId, slot);
        batch.push(slot);
      }
    }
    if (Array.isArray(row.tool_results) && row.tool_results.length) {
      for (const result of row.tool_results) observeResult(result, result?.call_id ?? result?.tool_call_id);
    } else if (!row.tool_calls?.length && (row.type === 'TOOL_RESULT' || row.type === 'GENERIC'
      || row.error || (!row.type && row.content))) {
      observeResult(row, row.call_id ?? row.tool_call_id);
    }
    observeMessage(row.content, time);
  }
  return { observeRow, report };
}

export async function extract(file, label = basename(file), skillPath = defaultSkill, observer) {
  const counts = () => ({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, totalTokens: 0 });
  const tokens = { plannerTurns: 0, ...counts(), peakContextTokens: 0, models: Object.create(null) };
  const tools = tracker(observer);
  let first, last;
  let active = 0;
  let lastContextTokens = 0;
  let currentModel = 'unknown';
  let lineNumber = 0;
  const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    lineNumber++;
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line.trim());
    } catch {
      throw new Error(file + ':' + lineNumber + ' invalid JSONL');
    }
    const time = timestamp(row.created_at ?? row.timestamp);
    observer?.row?.(row, time);
    if (Number.isFinite(time)) {
      first ??= time;
      if (last !== undefined) active += Math.max(0, Math.min(time - last, 600000));
      last = time;
    }
    if (row.type === 'session_meta' || row.type === 'turn_context') currentModel = row.payload?.model || currentModel;
    // Rollout event messages mirror usage. Count only the authoritative record.
    const usage = row.type === 'token_usage_record' ? row.payload?.usage : null;
    const planner = usage || row.type === 'PLANNER_RESPONSE' || (row.type == null && row.input_tokens != null);
    const rawCache = Number(usage ? usage.cached_input_tokens : row.cache_read_tokens) || 0;
    const rawInput = Number((usage ?? row).input_tokens) || 0;
    const cache = usage ? Math.min(rawCache, rawInput) : rawCache;
    const input = usage ? rawInput - cache : rawInput;
    if (planner) lastContextTokens = input + cache;
    tools.observeRow(row, time, lastContextTokens);
    if (!planner) continue;
    const model = tokens.models[usage ? currentModel : row.model || 'unknown'] ??= { turns: 0, ...counts() };
    tokens.plannerTurns++;
    model.turns++;
    const output = Number((usage ?? row).output_tokens) || 0;
    for (const target of [tokens, model]) {
      target.inputTokens += input;
      target.cacheReadTokens += cache;
      target.outputTokens += output;
      target.totalTokens += input + cache + output;
    }
    tokens.peakContextTokens = Math.max(tokens.peakContextTokens, input + cache);
  }
  tokens.cacheHitRatio = ratio(tokens.cacheReadTokens, tokens.inputTokens + tokens.cacheReadTokens);
  const timing = {
    wallClockSec: first === undefined ? 0 : Math.max(0, last - first) / 1000,
    activeSpanSec: active / 1000,
    avgSecPerTurn: ratio(active / 1000, tokens.plannerTurns),
  };
  const report = { label, tokens, timing, discipline: tools.report() };
  if (existsSync(skillPath)) report.skillBudget = skillBudget(skillPath);
  return report;
}

function metrics(report) {
  const { tokens, timing, discipline, skillBudget } = report;
  const { models, ...totals } = tokens;
  const { delegations, stallSignals, visualEvidence = {}, orchestratorEdits = {}, topTools, ...checks } = discipline;
  const { directRepoEditCalls, bigRepoEditCalls, bigRepoEditsAtHighContext } = orchestratorEdits;
  const { staleVisualAssetReads, liveCaptureRuns, previewCaptureWithoutBuildRuns } = visualEvidence;
  const { path, ...budget } = skillBudget ?? {};
  return { ...totals, ...timing, ...checks, delegations: delegations.total, ...stallSignals,
    staleVisualAssetReads, liveCaptureRuns, previewCaptureWithoutBuildRuns,
    directRepoEditCalls, bigRepoEditCalls, bigRepoEditsAtHighContext, ...budget };
}

const cell = value => String(value ?? '—').replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');

function markdown(a, b) {
  const left = metrics(a);
  const right = b ? metrics(b) : {};
  const rows = [
    '# Transcript metrics', '',
    b ? '| Metric | ' + cell(a.label) + ' | ' + cell(b.label) + ' | Δ B−A |' : '| Metric | ' + cell(a.label) + ' |',
    b ? '|---|---:|---:|---:|' : '|---|---:|',
  ];
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const x = left[key], y = right[key];
    const delta = typeof x === 'number' && typeof y === 'number' ? round(y - x) : null;
    rows.push('| ' + key + ' | ' + cell(x) + ' |' + (b ? ' ' + cell(y) + ' | ' + cell(delta) + ' |' : ''));
  }
  for (const run of b ? [a, b] : [a]) {
    const { delegations, topTools } = run.discipline;
    rows.push('', '## ' + cell(run.label), '');
    for (const [name, values] of Object.entries({ models: run.tokens.models, ...delegations, topTools })) {
      if (name === 'total' || name === 'runs' || name === 'timingSummary') continue;
      const summary = Object.entries(values).map(([key, v]) =>
        cell(key) + ' × ' + (name === 'models' ? v.turns + ' (' + v.totalTokens + ' tokens)' : v));
      rows.push('- ' + name + ' · ' + (summary.join(', ') || '—'));
    }
    if (run.skillBudget) rows.push('- skill · ' + cell(run.skillBudget.path));
    if (delegations.runs?.length) {
      rows.push('', '| clientRequestId | role | model | status | wallSec |', '|---|---|---|---|---:|');
      for (const { clientRequestId, taskId, role, model, status, wallSec } of delegations.runs) {
        const displayId = clientRequestId ?? taskIdSuffix(taskId);
        rows.push('| ' + [displayId, role, model, status, wallSec].map(cell).join(' | ') + ' |');
      }
    }
  }
  return rows.join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      compare: { type: 'boolean' }, json: { type: 'boolean' }, label: { type: 'string' },
      out: { type: 'string' }, 'skill-path': { type: 'string' },
    },
  });
  if (values.compare && positionals.length === 2) {
    console.log(markdown(...positionals.map(path => JSON.parse(readFileSync(path, 'utf8').trim()))));
    return;
  }
  if (values.compare || positionals.length !== 1) {
    throw new Error('Expected transcript.jsonl [--json] [--out file] or --compare a.json b.json');
  }
  const report = await extract(positionals[0], values.label, values['skill-path']);
  if (values.out) appendFileSync(values.out, JSON.stringify(report) + '\n');
  console.log(values.json ? JSON.stringify(report, null, 2) : markdown(report));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
