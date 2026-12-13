import { appendFileSync, createReadStream, existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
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
    ? (/delegate-task(?:%3A|:)([A-Za-z0-9._-]+)/i.exec(taskId)?.[1] ?? null)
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
  for (const ch of source) {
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
    medianWallSec: null, maxWallSec: null };
  const times = [];
  for (const { status, wallSec } of runs) {
    if (status === 'pending') continue;
    summary.pairedCount++;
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

function tracker() {
  const tools = Object.create(null);
  const pendingRuns = new Map();
  const unboundRuns = [];
  const pendingResultReads = new Map();
  const delegations = {
    total: 0, byRole: Object.create(null), byIsolation: Object.create(null), byModel: Object.create(null),
    runs: [],
  };
  const stallSignals = {
    taskCancelCount: 0, threadReadCount: 0,
    forbiddenSubagentOrSwarmCalls: 0, forbiddenTaskStatusPollingCalls: 0,
    resultReadTaskStatusCalls: 0,
  };
  const visualEvidence = {
    staleVisualAssetReads: 0, staleVisualAssetPaths: [],
    liveCaptureRuns: 0, previewCaptureWithoutBuildRuns: 0,
  };
  let sawPreviewBuildCheck = false;
  let sawPreviewServer = false;
  const discipline = {
    orchestratorCapabilitiesCount: 0, capabilitiesBeforeFirstDelegate: null,
    ensureCodegraphRuns: 0, codegraphBeforeFirstDelegate: null,
    resolveModelsRuns: 0, resolveModelsBeforeFirstDelegate: null,
    delegations, stallSignals, visualEvidence, toolCallTotal: 0,
  };

  function observeRow(row, time) {
    if (typeof row.content !== 'string') return;
    // Bind server-generated taskId from delegate_task tool output when clientRequestId was omitted.
    if (unboundRuns.length && row.content.includes('"taskId"') && row.content.includes('"childThreadId"')) {
      const taskIdMatch = /"taskId"\s*:\s*"([^"]+)"/.exec(row.content);
      const id = taskIdSuffix(taskIdMatch?.[1]);
      if (id && !pendingRuns.has(id)) {
        const model = /"model"\s*:\s*"([^"]+)"/.exec(row.content)?.[1] ?? null;
        const rawLinkTitle = /"link"\s*:\s*"\[((?:[^\]\\]|\\.)*)\]\(/.exec(row.content)?.[1];
        const linkTitle = rawLinkTitle
          ? rawLinkTitle.replace(/\\([[\]\\"])/g, '$1').replace(/\\\\/g, '\\')
          : null;
        let idx = linkTitle ? unboundRuns.findIndex(u => u.title === linkTitle) : -1;
        if (idx < 0 && model) idx = unboundRuns.findIndex(u => u.run.model === model);
        if (idx < 0) idx = 0;
        const [bound] = unboundRuns.splice(idx, 1);
        if (bound) {
          bound.run.taskId = taskIdMatch[1];
          pendingRuns.set(id, [bound.run]);
        }
      }
    }
    const wake = /Delegated task\s+(\S+)\s+\((.*?)\)\s+in child thread\s+\S+\s+\[(completed|failed|cancelled)\]/g;
    for (const [, taskId, wakeTitle, status] of row.content.matchAll(wake)) {
      const id = taskIdSuffix(taskId);
      let run = id ? pendingRuns.get(id)?.shift() : undefined;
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
      if (Number.isFinite(run.startedAt) && Number.isFinite(time)) {
        run.wallSec = round(Math.max(0, time - run.startedAt) / 1000);
      }
    }
    const prompt = /Use task_status with taskId\s+(\S+)\s+to read the result/g;
    for (const [, taskId] of row.content.matchAll(prompt)) {
      pendingResultReads.set(taskId, (pendingResultReads.get(taskId) ?? 0) + 1);
    }
  }

  function record(call, time) {
    const args = unwrapJsonString(call?.args);
    const server = unwrapJsonString(args?.ServerName);
    const wrapped = unwrapJsonString(args?.ToolName);
    const tool = wrapped || call?.name || 'unknown';
    // Keep unrelated MCP servers' task_status etc. out of T3 discipline counts.
    const isUnrelatedServer = Boolean(wrapped && server && !/^t3[-_]code(?:_direct)?$/i.test(server));
    let name = isUnrelatedServer
      ? server + '/' + wrapped
      : String(tool).replace(/^(?:mcp_{1,2}t3[-_]code(?:_direct)?_{1,2}|t3-code[./:])/i, '');
    let payload = args?.Arguments ?? args;
    if (!isUnrelatedServer && name === 'tool_call') {
      const deferred = unwrapJsonString(payload);
      const inner = typeof deferred === 'string'
        ? unwrapJsonString('"' + (/(?:^|[{,])\s*"name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(compactArgs(deferred))?.[1] ?? '') + '"')
        : unwrapJsonString(deferred?.name);
      if (typeof inner === 'string' && inner) {
        name = inner;
        if (typeof deferred !== 'string' && deferred?.arguments !== undefined) {
          payload = deferred.arguments;
        }
      }
    }
    increment(tools, name);
    discipline.toolCallTotal++;
    if (/^(?:read_file|read|view_image)$/i.test(name)) {
      const params = unwrapJsonString(payload);
      const file = unwrapJsonString(params?.Path ?? params?.path ?? params?.file_path);
      if (isHistoricalVisualAsset(file)) {
        visualEvidence.staleVisualAssetReads++;
        if (!visualEvidence.staleVisualAssetPaths.includes(file)) visualEvidence.staleVisualAssetPaths.push(file);
      }
    }
    switch (name) {
      case 'orchestrator_capabilities': discipline.orchestratorCapabilitiesCount++; break;
      case 'run_command':
      case 'Bash':
      case 'exec_command':
      case 'shell_command': {
        const params = unwrapJsonString(payload);
        const cmd = String(unwrapJsonString(params?.CommandLine ?? params?.command ?? params?.cmd) ?? '');
        if (/\bensure-codegraph\.(ps1|sh)\b/i.test(cmd)) discipline.ensureCodegraphRuns++;
        if (/\bresolve-models\.(ps1|sh)\b/i.test(cmd)) discipline.resolveModelsRuns++;
        // A transcript records commands, not whether the build or timestamp check succeeded.
        const build = cmd.search(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b|\bvite\s+build\b/i);
        const stat = cmd.search(/(?:(?:^|[\s;&|])stat(?=[ \t])|\bstat(?:Sync)?\s*\()[^;&|)\r\n]*[\s'"`(\\/](?:dist|build)(?=[\\/]|[\s'"`;&|)\r\n]|$)/i);
        const previewCmd = /\bvite\s+preview\b|\bpreview\s*\(|\bdist[\\/]/i.test(cmd);
        const devCmd = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?dev\b|\bvite\s+(?:dev|serve)\b/i.test(cmd);
        if (devCmd && !previewCmd) sawPreviewServer = false;
        const capture = cmd.search(/playwright|chromium|puppeteer/i);
        if (capture >= 0 && /screenshot|preview/i.test(cmd)) {
          visualEvidence.liveCaptureRuns++;
          const checked = sawPreviewBuildCheck || (build >= 0 && build < capture) || (stat >= 0 && stat < capture);
          if (!checked && (previewCmd || sawPreviewServer)) {
            visualEvidence.previewCaptureWithoutBuildRuns++;
          }
        }
        sawPreviewBuildCheck ||= build >= 0 || stat >= 0;
        if (previewCmd) sawPreviewServer = true;
        break;
      }
      case 'delegate_task': {
        if (!delegations.total) {
          discipline.capabilitiesBeforeFirstDelegate = discipline.orchestratorCapabilitiesCount > 0;
          discipline.codegraphBeforeFirstDelegate = discipline.ensureCodegraphRuns > 0;
          discipline.resolveModelsBeforeFirstDelegate = discipline.resolveModelsRuns > 0;
        }
        const { clientRequestId, role, isolation, model } = delegateFields(payload);
        const title = delegateTitle(payload);
        const run = {
          clientRequestId: clientRequestId ?? null, role: role ?? 'unknown',
          isolation: isolation ?? 'shared', model: model ?? 'unknown',
          startedAt: Number.isFinite(time) ? time : null, status: 'pending', wallSec: null,
        };
        delegations.runs.push(run);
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
        break;
      }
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
        break;
      }
      case 'invoke_subagent':
      case 'spawn_agent':
      case 'subagent':
      case 'swarm': stallSignals.forbiddenSubagentOrSwarmCalls++; break;
    }
  }

  function report() {
    delegations.timingSummary = timingSummary(delegations.runs);
    const topTools = Object.entries(tools).sort((a, b) => b[1] - a[1]).slice(0, 10);
    return { ...discipline, topTools: Object.fromEntries(topTools) };
  }
  return { observeRow, record, report };
}

export async function extract(file, label = basename(file), skillPath = defaultSkill) {
  const counts = () => ({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, totalTokens: 0 });
  const tokens = { plannerTurns: 0, ...counts(), peakContextTokens: 0, models: Object.create(null) };
  const tools = tracker();
  let first, last;
  let active = 0;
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
    const time = timestamp(row.created_at);
    if (Number.isFinite(time)) {
      first ??= time;
      if (last !== undefined) active += Math.max(0, Math.min(time - last, 600000));
      last = time;
    }
    tools.observeRow(row, time);
    if (Array.isArray(row.tool_calls)) row.tool_calls.forEach(call => tools.record(call, time));
    if (row.type !== 'PLANNER_RESPONSE' && !(row.type == null && row.input_tokens != null)) continue;
    const model = tokens.models[row.model || 'unknown'] ??= { turns: 0, ...counts() };
    tokens.plannerTurns++;
    model.turns++;
    const input = Number(row.input_tokens) || 0;
    const cache = Number(row.cache_read_tokens) || 0;
    const output = Number(row.output_tokens) || 0;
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
  const { delegations, stallSignals, visualEvidence = {}, topTools, ...checks } = discipline;
  const { staleVisualAssetReads, liveCaptureRuns, previewCaptureWithoutBuildRuns } = visualEvidence;
  const { path, ...budget } = skillBudget ?? {};
  return { ...totals, ...timing, ...checks, delegations: delegations.total, ...stallSignals,
    staleVisualAssetReads, liveCaptureRuns, previewCaptureWithoutBuildRuns, ...budget };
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
