import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { delegateFields, extract as readTranscript, unwrapJsonString } from '../scripts/extract-transcript-metrics.mjs';
import { loadBench, score } from '../scripts/score-review-bench.mjs';
import { evaluate, scenarios } from '../scripts/score-behavior.mjs';
import { replayActivity } from '../scripts/replay-activity.mjs';
import { refresh } from '../tier-r-review-bench/R01-auth-bypass/files/src/session.js';
import { Ledger } from '../tier-r-review-bench/R02-concurrency-race/files/src/ledger.js';
import { reserve } from '../tier-r-review-bench/R02-concurrency-race/files/src/quota.js';
import { readBalance } from '../tier-r-review-bench/R02-concurrency-race/files/src/balance.js';
import { publish } from '../tier-r-review-bench/R03-cross-module-contract/files/src/report.js';
import { distinctTags } from '../tier-r-review-bench/R04-clean-refactor/files/src/tags.js';
import { ticketsForOwner } from '../tier-r-review-bench/R05-clean-feature/files/src/tickets.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const benchDir = join(root, 'tier-r-review-bench');
const bench = loadBench(benchDir);
const sample = name => join(benchDir, 'sample-predictions', 'run-' + name + '.json');
function cli(script, ...args) {
  return execFileSync(process.execPath, [join(root, 'scripts', script + '.mjs'), ...args],
    { encoding: 'utf8', timeout: 10000, env: { ...process.env, TZ: 'UTC' } });
}
const extract = (...args) => cli('extract-transcript-metrics', ...args);
const review = (...args) => cli('score-review-bench', '--bench', benchDir, ...args);

function fixture(t) {
  const dir = mkdtempSync(join(root, '.test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return (name, text) => {
    const path = join(dir, name);
    if (text !== undefined) writeFileSync(path, text);
    return path;
  };
}

const partial = '{"clientRequestId":"req","role":"review","isolation":"worktree",' +
  '"target":{"providerInstanceId":"local","model":"beta"},"task":"truncated';
const mcp = (name, args) => ({
  name: 'call_mcp_tool',
  args: { ServerName: '"t3-code"', ToolName: JSON.stringify(name), Arguments: args },
});

async function transcript(t, ...rows) {
  return readTranscript(fixture(t)('sample.jsonl', rows.map(row => JSON.stringify(row)).join('\n')));
}

const at = seconds => new Date(Date.UTC(2025, 0, 1, 0, 0, seconds)).toISOString();
const item = (seconds, payload) => ({ timestamp: at(seconds), type: 'response_item', payload });
const invoke = (seconds, call_id, name, args) =>
  item(seconds, { type: 'function_call', name, call_id, arguments: JSON.stringify(args) });
const output = (call_id, value) =>
  item(4, { type: 'function_call_output', call_id, output: value });
const wakeup = taskId => 'Delegated task ' + taskId + ' (Check) in child thread child [completed]';

test('compact failed tool result cannot claim a later successful retry', async t => {
  const taskId = 'delegate-task:retry';
  const call = mcp('delegate_task', { clientRequestId: 'retry' });
  const { discipline: d } = await transcript(t,
    { created_at: at(0), tool_calls: [call] },
    { type: 'TOOL_RESULT', status: 'FAILED', content: 'call_mcp_tool failed: invalid arguments' },
    { created_at: at(2), tool_calls: [call] },
    { type: 'TOOL_RESULT', content: JSON.stringify({ taskId }) },
    { created_at: at(7), content: wakeup(taskId) });
  assert.deepEqual(d.delegations.runs.map(r => [r.status, r.wallSec]), [['rejected', null], ['completed', 5]]);
  assert.equal(d.stallSignals.rejectedDelegateCalls, 1);
});

test('pretty-printed rejection with a task ID cannot consume the retry wakeup', async t => {
  const taskId = 'delegate-task:retry';
  const call = mcp('delegate_task', { clientRequestId: 'retry' });
  const { discipline: d } = await transcript(t,
    { tool_calls: [call] },
    { type: 'TOOL_RESULT', content: JSON.stringify({ taskId, status: 'FAILED' }, null, 2) },
    { tool_calls: [call] }, { tool_results: [{ taskId }] }, { content: wakeup(taskId) });
  assert.deepEqual(d.delegations.runs.map(r => r.status), ['rejected', 'completed']);
  assert.equal(d.stallSignals.rejectedDelegateCalls, 1);
});

test('confirmed tasks sharing a request ID wake by full task ID', async t => {
  const call = mcp('delegate_task', { clientRequestId: 'review' });
  const a = 'delegate-task:review:a', b = 'delegate-task:review:b';
  const { discipline: d } = await transcript(t, { tool_calls: [call, call] },
    { tool_results: [{ taskId: a }, { taskId: b }] }, { content: wakeup(b) });
  assert.deepEqual(d.delegations.runs.map(r => [r.taskId, r.status]), [[a, 'pending'], [b, 'completed']]);
});

test('explicit failures override task IDs in direct results', async t => {
  const taskId = 'delegate-task:bad';
  const failures = ['invalid', 'Failed', 'ERROR', 'Rejected'].map(status => ({ status, taskId }));
  failures.push({ error: 'bad', taskId }, { is_error: true, taskId }, { isError: true, taskId },
    { _tag: 'OrchestratorMcpFailure', code: 'invalid_request' },
    'call_mcp_tool failed: invalid arguments', 'delegate_task failed');
  const { discipline: d } = await transcript(t, ...failures.flatMap((result, i) => [
    invoke(0, String(i), 'delegate_task', {}), output(String(i), JSON.stringify(result)),
  ]));
  assert.equal(d.stallSignals.rejectedDelegateCalls, failures.length);
  assert.ok(d.delegations.runs.every(r => r.status === 'rejected' && !r.taskId));
});

test('confirmed task wakes before an unanswered retry with the same request ID', async t => {
  const args = { clientRequestId: 'retry' }, taskId = 'delegate-task:retry';
  const { discipline: d } = await transcript(t,
    invoke(0, 'a', 'delegate_task', args), invoke(2, 'b', 'delegate_task', args),
    output('a', { taskId }), item(9, { type: 'user_message', message: wakeup(taskId) }),
    item(10, { type: 'function_call_output', call_id: 'b', status: 'FAILED', output: '' }));
  assert.deepEqual(d.delegations.runs.map(r => [r.status, r.wallSec]), [['completed', 9], ['rejected', null]]);
});

test('compact exact title beats duplicate request IDs behind an unrelated tool', async t => {
  const call = title => mcp('delegate_task', { clientRequestId: 'retry', title });
  const taskId = 'delegate-task:retry';
  const { discipline: d } = await transcript(t,
    { created_at: at(0), tool_calls: [{ name: 'read_file' }, call('First'), call('Second')] },
    { tool_results: [{ taskId, link: '[Second](t3-thread://child)' }, 'ok', { isError: true }] },
    { created_at: at(8), content: wakeup(taskId) });
  assert.deepEqual(d.delegations.runs.map(r => [r.status, r.wallSec]), [['rejected', null], ['completed', 8]]);
});

test('compact rejection without a task ID selects the unique delegate title', async t => {
  const call = title => mcp('delegate_task', { title });
  const taskId = 'delegate-task:first';
  for (const identity of [{ title: 'Second' }, { link: '[Second](t3-thread://child)' }]) {
    const { discipline: d } = await transcript(t,
      { tool_calls: [{ name: 'read_file' }, call('First'), call('Second')] },
      { tool_results: [{ status: 'REJECTED', ...identity }, { taskId, title: 'First' }, 'ok'] },
      { content: wakeup(taskId) });
    assert.deepEqual(d.delegations.runs.map(r => r.status), ['completed', 'rejected']);
    assert.equal(d.stallSignals.rejectedDelegateCalls, 1);
  }
});

test('compact status results cannot bind an old task to a new delegate', async t => {
  const status = mcp('task_status', { taskId: 'old' });
  const delegate = mcp('delegate_task', { clientRequestId: 'new' });
  for (const identity of [{}, { toolName: 'task_status' }, { name: 'task_status' }, { tool_name: 'task_status' }]) {
    const { discipline: d } = await transcript(t,
      { tool_calls: [status, delegate] },
      { tool_results: [{ ...identity, taskId: 'old', childThreadId: 'child' }, { status: 'REJECTED' }] });
    assert.deepEqual(d.delegations.runs.map(r => [r.status, r.taskId]), [['rejected', undefined]]);
    assert.equal(d.stallSignals.rejectedDelegateCalls, 1);
  }
});

test('compact slots honor explicit tool names and out-of-order status IDs', async t => {
  const { discipline: d } = await transcript(t,
    { tool_calls: [mcp('delegate_task', {}), { name: 'read_file' }, mcp('task_status', { taskId: 'old' })] },
    { tool_results: [{ name: 'read_file', content: 'ok' }, { taskId: 'old' }, { status: 'REJECTED' }] });
  assert.equal(d.stallSignals.rejectedDelegateCalls, 1);
});

test('compact model breaks tied title and ID matches, but a unique ID beats model', async t => {
  const call = (clientRequestId, model) => mcp('delegate_task', { title: 'Check', clientRequestId, target: { model } });
  const { discipline: d } = await transcript(t,
    { tool_calls: [call('same', 'alpha'), call('same', 'beta'), call('other', 'gamma')] },
    { tool_results: [
      { taskId: 'delegate-task:same', title: 'Check', model: 'beta' },
      { taskId: 'delegate-task:other', title: 'Check', model: 'alpha' },
      { status: 'REJECTED' },
    ] });
  assert.deepEqual(d.delegations.runs.map(r => r.taskId), [undefined, 'delegate-task:same', 'delegate-task:other']);
});

test('ACP shell decodes each launch independently and skips mixed status results', async t => {
  const launch = taskId => ({ structuredContent: { taskId, childThreadId: 'child', status: 'running' } });
  const cmd = 'acp-mcp-call delegate_task -';
  const lines = (...values) => values.map(v => JSON.stringify(v)).join('\n');
  const { discipline: d } = await transcript(t,
    invoke(0, 'a', 'exec_command', { cmd: [cmd, cmd, cmd].join('; ') }),
    output('a', lines(launch('a'), { ...launch('bad'), isError: true }, launch('b'))),
    invoke(1, 'b', 'exec_command', { cmd: cmd + '; acp-mcp-call task_status -' }),
    output('b', lines(launch('c'), launch('old'))),
    invoke(2, 'c', 'exec_command', { cmd }),
    output('c', lines({ taskId: 'incomplete' }, { ...launch('bad'), error: 'failed' },
      { taskId: 'old', childThreadId: 'child', status: 'completed', latestTerminalRunId: 'done' })),
    invoke(3, 'd', 'exec_command', { cmd: 'acp-mcp-call task_status -; echo "avoid task_status" | ' + cmd }),
    output('d', lines(launch('old'), launch('d'))));
  assert.deepEqual(d.delegations.runs.map(r => r.taskId), ['a', 'b', 'c', 'd']);
});

test('ACP text failures consume a launch slot and queried status IDs are never imported', async t => {
  const cmd = 'acp-mcp-call delegate_task -; acp-mcp-call task_status \'{"taskId":"old-task-id"}\'';
  const old = JSON.stringify({ structuredContent: { taskId: 'old-task-id', childThreadId: 'child', status: 'running' } });
  const next = JSON.stringify({ taskId: 'new', childThreadId: 'child', status: 'running' });
  const { discipline: d } = await transcript(t,
    invoke(0, 'a', 'exec_command', { cmd }),
    output('a', 'call_mcp_tool failed: invalid arguments\n' + old),
    invoke(1, 'b', 'exec_command', { cmd }), output('b', old));
  assert.equal(d.delegations.total, 0);
  const retry = await transcript(t,
    invoke(2, 'c', 'exec_command', { cmd: "acp-mcp-call delegate_task '{\"role\":\"review\"}'; " + cmd }),
    output('c', 'call_mcp_tool failed: invalid arguments\n' + next + '\n' + old));
  assert.deepEqual(retry.discipline.delegations.runs.map(r => [r.taskId, r.role]), [['new', 'unknown']]);
});

test('mixed ACP commands keep launch metadata separate from status arguments', async t => {
  const args = JSON.stringify({ role: 'review', target: { model: 'alpha' }, isolation: 'worktree', clientRequestId: 'req' });
  const status = JSON.stringify({ taskId: 'old' });
  for (const cmd of [
    "acp-mcp-call delegate_task '" + args + "'; acp-mcp-call task_status '" + status + "'",
    "acp-mcp-call delegate_task - <<'END'\n" + args + "\nEND\nacp-mcp-call task_status '" + status + "'",
    "echo '" + args + "' | & $env:T3_ACP_MCP_CALL delegate_task -\necho '" + status + "' | & $env:T3_ACP_MCP_CALL task_status -",
  ]) {
    const launch = taskId => JSON.stringify({ structuredContent: { taskId, childThreadId: 'child', status: 'running' } });
    const { discipline: d } = await transcript(t,
      invoke(0, 'a', 'exec_command', { cmd }), output('a', launch('new') + '\n' + launch('old')));
    assert.deepEqual(d.delegations.runs.map(r => [r.role, r.model, r.isolation, r.clientRequestId]),
      [['review', 'alpha', 'worktree', 'req']]);
  }
});

test('exec patch documentation and script readers never count as preflight', async t => {
  const scripts = 'ensure-codegraph.sh --sync resolve-models.sh';
  const patch = '*** Begin Patch\n*** Add File: docs.md\n+' + scripts + '\n*** End Patch';
  const { discipline: d } = await transcript(t,
    item(0, { type: 'custom_tool_call', name: 'exec', input: 'await tools.apply_patch(' + JSON.stringify(patch) + ')' }),
    ...['Get-Content', 'cat', 'head', 'tail', 'rg', 'grep', 'Select-String'].map(reader =>
      invoke(1, reader, 'exec_command', { cmd: reader + ' ' + scripts })),
    invoke(2, 'js', 'exec', 'fs.readFileSync("' + scripts + '")'));
  assert.deepEqual([d.ensureCodegraphRuns, d.ensureCodegraphSyncRuns, d.resolveModelsRuns], [0, 0, 0]);
  assert.equal(d.orchestratorEdits.directRepoEditCalls, 1);
});

test('raw patch literals preserve backslashes and only executable preflight commands count', async t => {
  const patch = '*** Begin Patch\n*** Update File: docs/guide.md\n@@\n' +
    '+Run ensure-codegraph.sh --sync and resolve-models.sh\\n+x\\n+y\\n+z\n*** End Patch';
  const source = 'await tools.apply_patch(String.raw`' + patch + '`)';
  const { discipline: d } = await transcript(t,
    invoke(0, 'patch', 'exec', source),
    invoke(1, 'js', 'exec', "fs.promises.readFile('skills/scripts/ensure-codegraph.sh'); readFile('resolve-models.sh')"),
    ...["sed -n '1,20p'", 'awk', 'less', 'more', 'type', 'echo'].map(reader =>
      invoke(2, reader, 'exec_command', { cmd: reader + ' skills/scripts/resolve-models.sh ensure-codegraph.sh' })));
  assert.equal(d.orchestratorEdits.directRepoEditCalls, 1);
  assert.deepEqual(d.orchestratorEdits.editedRepoFiles, ['docs/guide.md']);
  assert.equal(d.orchestratorEdits.bigRepoEditCalls, 0);
  assert.deepEqual([d.ensureCodegraphRuns, d.ensureCodegraphSyncRuns, d.resolveModelsRuns], [0, 0, 0]);
  const cmd = 'await tools.exec_command({cmd: `echo ready; sh ensure-codegraph.sh --sync; sh resolve-models.sh`})';
  const { discipline: adjacent } = await transcript(t, invoke(3, 'both', 'exec', source + '; ' + cmd));
  assert.deepEqual([adjacent.ensureCodegraphRuns, adjacent.ensureCodegraphSyncRuns, adjacent.resolveModelsRuns], [1, 1, 1]);
});

test('exec decodes JS patch literals once, preserving escaped newlines and CRLF paths', async t => {
  const patch = '*** Begin Patch\r\n*** Add File: src\\a.ts\r\n+const s = "a\\n+b\\n+c\\n+d";\r\n*** End Patch';
  const { discipline: d } = await transcript(t,
    invoke(0, 'js', 'exec', 'tools.apply_patch(' + JSON.stringify(patch) + ')'));
  assert.deepEqual(d.orchestratorEdits.editedRepoFiles, ['src/a.ts']);
  assert.equal(d.orchestratorEdits.bigRepoEditCalls, 0);
});

test('raw code starting with a quoted directive is not a truncated JSON string', async t => {
  const edits = await editMetrics(t, { tool_calls: [
    { name: 'write_file', args: { Path: 'src/a.js', Content: '"use strict";\nconst s = "a\\nb\\nc\\nd";' } },
  ] });
  assert.equal(edits.directRepoEditCalls, 1);
  assert.equal(edits.bigRepoEditCalls, 0);
});

test('rollout caps cached tokens at inclusive input', async t => {
  const usage = { input_tokens: 10, cached_input_tokens: 50, output_tokens: 2 };
  const { tokens } = await transcript(t, { type: 'token_usage_record', payload: { usage } });
  assert.deepEqual([tokens.cacheReadTokens, tokens.totalTokens, tokens.peakContextTokens], [10, 12, 10]);
});

test('reusing a rollout call ID for an unrelated tool drops the stale delegate slot', async t => {
  const { discipline: d } = await transcript(t, invoke(0, 'a', 'delegate_task', {}),
    invoke(1, 'a', 'read_file', {}), output('a', { taskId: 'unrelated' }));
  assert.equal(d.delegations.runs[0].taskId, undefined);
});

test('rollout counts inclusive input once and attributes each usage record to its current model', async t => {
  const usage = { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5 };
  const record = { type: 'token_usage_record', payload: { usage } };
  const { tokens, timing } = await transcript(t,
    { ...record, timestamp: at(0) },
    { type: 'session_meta', payload: { model: 'alpha' } }, record,
    { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: usage } } },
    { type: 'turn_context', payload: { model: 'beta' } },
    { type: 'event_msg', payload: { type: 'item_completed', usage } },
    { ...record, timestamp: at(12), payload: { usage: { input_tokens: 200, output_tokens: 7 } } });
  const { models, ...counts } = tokens;
  assert.deepEqual(counts, { plannerTurns: 3, inputTokens: 240, cacheReadTokens: 160,
    outputTokens: 17, totalTokens: 417, peakContextTokens: 200, cacheHitRatio: 0.4 });
  assert.deepEqual(models.alpha, { turns: 1, inputTokens: 20, cacheReadTokens: 80, outputTokens: 5, totalTokens: 105 });
  assert.deepEqual(models.unknown, models.alpha);
  assert.equal(models.beta.totalTokens, 207);
  assert.deepEqual(timing, { wallClockSec: 12, activeSpanSec: 12, avgSecPerTurn: 4 });
});

test('rollout pairs out-of-order outputs by call ID and consumes mirrored prompts only once', async t => {
  const args = { clientRequestId: 'retry', target: { model: 'alpha' } };
  const taskId = 'node:delegated-task:delegate-task%3Aserver';
  const message = wakeup(taskId) + '\nUse task_status with taskId ' + taskId + ' to read the result';
  const { discipline: d } = await transcript(t,
    invoke(0, 'a', 'delegate_task', args), invoke(3, 'b', 'mcp__t3_code_direct__delegate_task', args),
    output('b', [{ type: 'text', text: JSON.stringify({ taskId, childThreadId: 'child' }) }]),
    output('a', 'OrchestratorMcpFailure: Provider is not authenticated'),
    invoke(5, 'c', 't3_thread_wait', {}),
    item(6, { type: 'message', role: 'assistant', content: [{ text: message }] }),
    item(9, { type: 'message', role: 'user', content: [{ type: 'input_text', text: message }] }),
    { timestamp: at(9), type: 'event_msg', payload: { type: 'user_message', message: message.replace('\n', ' \r\n') + '\n' } },
    invoke(10, 'd', 'task_status', { taskId }), invoke(11, 'e', 'task_status', { taskId }));
  assert.deepEqual(d.delegations.runs.map(r => [r.status, r.taskId, r.wallSec]),
    [['rejected', undefined, null], ['completed', taskId, 6]]);
  assert.deepEqual(d.delegations.timingSummary, { pairedCount: 1, completedCount: 1, failedCount: 0,
    cancelledCount: 0, rejectedCount: 1, medianWallSec: 6, maxWallSec: 6 });
  const s = d.stallSignals;
  assert.deepEqual([s.rejectedDelegateCalls, s.threadWaitCount, s.resultReadTaskStatusCalls,
    s.forbiddenTaskStatusPollingCalls], [1, 1, 1, 1]);
});

test('rollout custom calls track scripts, patches, and shell output with a user event wakeup', async t => {
  const custom = (call_id, name, input) => item(0, { type: 'custom_tool_call', call_id, name, input });
  const patch = '*** Begin Patch\n*** Add File: src/a.ts\n+1\n+2\n+3\n+4\n*** End Patch';
  const taskId = 'delegate-task:shell';
  const { discipline: d } = await transcript(t,
    { type: 'token_usage_record', payload: { usage: { input_tokens: 200000, cached_input_tokens: 100000 } } },
    custom('a', 'exec', 'await tools.exec_command({cmd: "pwsh ensure-codegraph.ps1 -Sync"})'),
    custom('b', 'exec', 'sh resolve-models.sh'), custom('c', 'apply_patch', patch),
    custom('d', 'exec', 'await tools.apply_patch(' + JSON.stringify(patch) + ')'),
    custom('e', 'exec', 'acp-mcp-call delegate_task -'),
    item(1, { type: 'custom_tool_call_output', call_id: 'e', output: { structuredContent: { taskId, childThreadId: 'child' } } }),
    { type: 'event_msg', timestamp: at(6), payload: { type: 'user_message', message: wakeup(taskId) } });
  assert.deepEqual([d.ensureCodegraphRuns, d.ensureCodegraphSyncRuns, d.resolveModelsRuns], [1, 1, 1]);
  assert.equal(d.orchestratorEdits.bigRepoEditsAtHighContext, 2);
  assert.equal(d.delegations.runs[0].wallSec, 6);
  assert.equal(d.stallSignals.forbiddenTaskStatusPollingCalls, 0);
});

test('compact edit fields decode individually and sum visible chunk maxima through truncation', async t => {
  const four = JSON.stringify('a\nb\nc\nd');
  const chunks = [{ Target: 'a\nb', Replacement: 'a\nb' }, { Replacement: 'c\nd' }];
  const calls = [
    ['edit_file', { Target: four }], ['edit_file', { Replacement: four.slice(0, -1) + '\\' }],
    ['write_file', { Content: four }], ['NotebookEdit', { new_source: four }],
    ['Edit', { old_string: four }], ['Edit', { new_string: four }],
    ['replace_file_content', { TargetContent: four }], ['replace_file_content', { ReplacementContent: four }],
    ['edit_file', { Edits: [{ Target: JSON.stringify('a\nb') }, { Replacement: JSON.stringify('c\nd') }] }],
    ['edit_file', { Edits: JSON.stringify(chunks) }],
    ['edit_file', { Edits: JSON.stringify(chunks).slice(0, -3) }],
    ['edit_file', { Edits: JSON.stringify(JSON.stringify(chunks)).slice(0, -5) }],
  ].map(([name, args]) => ({ name, args: { Path: '"src/a.ts"', ...args } }));
  const edits = await editMetrics(t, { input_tokens: 200000, tool_calls: [...calls,
    { name: 'edit_file', args: { Path: 'src/a.ts', Edits: chunks.slice(0, 1) } }] });
  assert.equal(edits.directRepoEditCalls, calls.length + 1);
  assert.equal(edits.bigRepoEditCalls, calls.length);
  assert.equal(edits.bigRepoEditsAtHighContext, calls.length);
});

test('compact rejection evicts both unbound and reused IDs before a later retry', async t => {
  const taskId = 'delegate-task:retry';
  const args = { title: 'Check', target: { model: 'alpha' } };
  const retry = { ...args, clientRequestId: 'retry' };
  const { discipline: d } = await transcript(t,
    { created_at: at(0), tool_calls: [mcp('delegate_task', args), mcp('delegate_task', retry)] },
    { type: 'GENERIC', status: 'INVALID', error: 'unknown tool', content: 'Error invalid tool call' },
    { type: 'TOOL_RESULT', content: 'Invalid parameters' },
    { created_at: at(10), tool_calls: [mcp('delegate_task', { target: 'invalid' }), mcp('delegate_task', args)] },
    { tool_results: [{ isError: true }, { content: JSON.stringify({ taskId, childThreadId: 'child', model: 'alpha' }) }] },
    { created_at: at(376), content: wakeup(taskId) },
    { created_at: at(377), content: wakeup('delegate-task:other') });
  assert.deepEqual(d.delegations.runs.map(r => r.status), ['rejected', 'rejected', 'rejected', 'completed']);
  assert.equal(d.stallSignals.malformedDelegateTargetCalls, 1);
  assert.equal(d.stallSignals.rejectedDelegateCalls, 3);
  assert.equal(d.delegations.timingSummary.maxWallSec, 366);
});

test('mixed compact call IDs keep unrelated outputs and failed attempts out of the retry', async t => {
  const first = { ...mcp('delegate_task', { clientRequestId: 'same' }), id: 'early' };
  const second = mcp('delegate_task', { clientRequestId: 'same' });
  const taskId = 'delegate-task:assigned';
  const { discipline: d } = await transcript(t,
    { created_at: at(0), tool_calls: [first, { name: 'read_file', id: 'read' }, second] },
    { type: 'TOOL_RESULT', tool_call_id: 'read', content: 'unknown tool' },
    { type: 'TOOL_RESULT', tool_call_id: 'early', content: '{"error":"unavailable"}' },
    { type: 'GENERIC', content: JSON.stringify({ taskId, childThreadId: 'child' }) },
    { created_at: at(3), content: wakeup(taskId) });
  assert.deepEqual(d.delegations.runs.map(r => [r.status, r.taskId]), [['rejected', undefined], ['completed', taskId]]);
});

test('ACP shell recovers multiple accepted IDs, excludes status reads and splits sync commands', async t => {
  const first = 'node:delegated-task:first', second = 'node:delegated-task:second';
  const accepted = taskId => ({ structuredContent: { taskId, childThreadId: 'child', status: 'starting' } });
  const cmd = 'echo \'{"role":"review","isolation":"worktree","target":{"model":"alpha"}}\' | & $env:T3_ACP_MCP_CALL delegate_task -';
  const { discipline: d } = await transcript(t,
    { created_at: at(0), tool_calls: [
      { name: 'bash', args: { command: 'cat ensure-codegraph.sh && sh ensure-codegraph.sh && pwsh ensure-codegraph.ps1 -Sync' } },
      { name: 'bash', args: { command: 'sh ensure-codegraph.sh --sync' } },
      { name: 'run_command', args: { CommandLine: JSON.stringify(cmd) } },
      { name: 'run_command', args: { CommandLine: 'acp-mcp-call task_status -' } },
    ] },
    { tool_results: ['ok', 'ok', [accepted(first), accepted(first), accepted(second)], accepted(first)] },
    { created_at: at(1), tool_calls: [{ name: 'run_command', args: { CommandLine: 'node -e "...\n<truncated 99 bytes>' } }] },
    { type: 'GENERIC', content: 'Command output:\n' + JSON.stringify(accepted('delegate-task:third')) },
    { created_at: at(4), content: wakeup(second) },
    { created_at: at(6), content: wakeup(first) });
  assert.deepEqual([d.ensureCodegraphRuns, d.ensureCodegraphSyncRuns], [3, 2]);
  assert.equal(d.delegations.total, 3);
  assert.deepEqual(d.delegations.runs.map(r => [r.taskId, r.wallSec]),
    [[first, 6], [second, 4], ['delegate-task:third', null]]);
  const run = d.delegations.runs[0];
  assert.deepEqual([run.role, run.isolation, run.model], ['review', 'worktree', 'alpha']);
});

test('decode wrapped fields, complete objects and compact Arguments without guessing partial values', () => {
  assert.equal(unwrapJsonString(JSON.stringify(JSON.stringify('delegate_task'))), 'delegate_task');
  const expected = { clientRequestId: 'req', role: 'review', isolation: 'worktree',
    providerInstanceId: 'local', model: 'beta' };
  assert.deepEqual(delegateFields(partial), expected);
  assert.deepEqual(delegateFields(JSON.stringify(partial).slice(0, -1)), expected);
  assert.deepEqual(delegateFields(partial + '"}'), expected);
  assert.equal(delegateFields({ target: '{"model":"alpha"}' }).model, 'alpha');
  assert.deepEqual(delegateFields('{"role":"incompl'), {});
});

test('transcript CLI handles model turns, idle gaps, wrappers, scripts and stall signals', t => {
  const file = fixture(t);
  const rows = [
    { type: 'USER_INPUT', created_at: '2026/12/10 9:00:00' },
    { type: 'PLANNER_RESPONSE', created_at: '2026-12-10T09:00:10Z', model: 'a',
      input_tokens: 10, cache_read_tokens: 20, output_tokens: 3, tool_calls: [
        mcp('orchestrator_capabilities', '{}'),
        { name: 'run_command', args: { CommandLine: '"pwsh ensure-codegraph.ps1"' } },
        { name: 'run_command', args: { CommandLine: 'sh resolve-models.sh' } },
        mcp('delegate_task', partial),
      ] },
    { type: 'GENERIC', source: 'MODEL', created_at: 'bad', tool_calls: [
      { name: 'invoke_subagent' }, { name: 'swarm' }, mcp('task_status'), mcp('task_cancel'),
      { name: 'mcp__t3_code__t3_thread_read' },
      { name: 'call_mcp_tool', args: { ServerName: 'unrelated', ToolName: 'task_status' } },
    ] },
    { type: 'PLANNER_RESPONSE', created_at: '2026/12/10 10:00:10', model: 'b',
      input_tokens: 40, cache_read_tokens: 5, output_tokens: 7, tool_calls: [
        mcp('delegate_task', { role: '"implementation"', target: { model: 'alpha' } }),
        { name: 'run_command', args: { CommandLine: 'ensure-codegraph.sh && resolve-models.ps1' } },
      ] },
  ];
  const input = file('transcript.jsonl', rows.map(row => JSON.stringify(row)).join('\r\n'));
  const skill = file('skill.md', '中文\nABC\n');
  const report = JSON.parse(extract(input, '--label', 'A', '--skill-path', skill, '--json'));
  assert.equal(report.label, 'A');
  assert.deepEqual(report.skillBudget, { path: skill, lines: 2, chars: 7, bytes: 11, maxLineChars: 3, estTokens: 3 });
  const { models, ...counts } = report.tokens;
  assert.deepEqual(counts, { plannerTurns: 2, inputTokens: 50, cacheReadTokens: 25, outputTokens: 10,
    totalTokens: 85, peakContextTokens: 45, cacheHitRatio: 0.3333 });
  assert.deepEqual(models.a, { turns: 1, inputTokens: 10, cacheReadTokens: 20, outputTokens: 3, totalTokens: 33 });
  assert.equal(models.b.totalTokens, 52);
  assert.deepEqual(report.timing, { wallClockSec: 3610, activeSpanSec: 610, avgSecPerTurn: 305 });
  const d = report.discipline;
  assert.deepEqual([d.orchestratorCapabilitiesCount, d.ensureCodegraphRuns, d.resolveModelsRuns], [1, 2, 2]);
  assert.deepEqual([d.capabilitiesBeforeFirstDelegate, d.codegraphBeforeFirstDelegate,
    d.resolveModelsBeforeFirstDelegate], [true, true, true]);
  const { runs, timingSummary, ...totals } = d.delegations;
  assert.deepEqual(totals, { total: 2, byRole: { review: 1, implementation: 1 },
    byIsolation: { worktree: 1, shared: 1 }, byModel: { beta: 1, alpha: 1 }, byResearchModel: {} });
  assert.deepEqual(runs.map(r => [r.clientRequestId, r.status, r.wallSec]),
    [['req', 'pending', null], [null, 'pending', null]]);
  assert.deepEqual(timingSummary, { pairedCount: 0, completedCount: 0, failedCount: 0, cancelledCount: 0,
    rejectedCount: 0, medianWallSec: null, maxWallSec: null });
  assert.deepEqual(d.stallSignals, { taskCancelCount: 1, threadReadCount: 1, threadWaitCount: 0, rejectedDelegateCalls: 0,
    malformedDelegateTargetCalls: 0, waitModeDelegations: 0,
    forbiddenSubagentOrSwarmCalls: 2, forbiddenTaskStatusPollingCalls: 1, resultReadTaskStatusCalls: 0 });
  assert.equal(d.toolCallTotal, 12);
  assert.equal(d.topTools['unrelated/task_status'], 1);
  assert.equal(d.topTools.delegate_task, 2);
});

test('research model counts and raw delegation signals render in JSON and Markdown comparisons', t => {
  const file = fixture(t);
  const input = file('research.jsonl', JSON.stringify({ tool_calls: [
    { name: 'delegate_task', args: { role: 'research', target: { model: 'alpha' }, mode: 'wait' } },
    mcp('delegate_task', { role: 'research', target: '{"model":"alpha"}', mode: 'async' }),
    mcp('delegate_task', JSON.stringify({ role: 'research', target: '{"model":"beta"}', mode: 'wait' })),
    mcp('delegate_task', { role: 'research', target: null }),
    mcp('delegate_task', { role: 'review', target: { model: 'beta' } }),
  ] }));
  const json = extract(input, '--json');
  const { delegations, stallSignals } = JSON.parse(json).discipline;
  assert.deepEqual(delegations.byResearchModel, { alpha: 2, beta: 1, unknown: 1 });
  assert.deepEqual(delegations.byModel, { alpha: 2, beta: 2, unknown: 1 });
  assert.equal(stallSignals.malformedDelegateTargetCalls, 3);
  assert.equal(stallSignals.waitModeDelegations, 2);

  const md = extract(input);
  assert.ok(md.includes('| malformedDelegateTargetCalls | 3 |'));
  assert.ok(md.includes('| waitModeDelegations | 2 |'));
  const empty = extract(file('empty.jsonl', ''), '--json');
  const compare = extract('--compare', file('a.json', empty), file('b.json', json));
  assert.ok(compare.includes('| malformedDelegateTargetCalls | 0 | 3 | 3 |'));
  assert.ok(compare.includes('| waitModeDelegations | 0 | 2 | 2 |'));
  assert.ok(compare.includes('- byResearchModel · —'));
  for (const report of [md, compare]) {
    assert.ok(report.includes('- byResearchModel · alpha × 2, beta × 1, unknown × 1'));
    assert.doesNotMatch(report, /\[object Object\]/);
  }
});

test('raw delegation signals count only explicit, complete top-level arguments', async t => {
  const file = fixture(t);
  async function signals(...args) {
    const input = file('raw.jsonl', JSON.stringify({ tool_calls: args.map(arg => mcp('delegate_task', arg)) }));
    const { stallSignals } = (await readTranscript(input)).discipline;
    return [stallSignals.malformedDelegateTargetCalls, stallSignals.waitModeDelegations];
  }
  assert.deepEqual(await signals(...[null, '', 0, false, []].map(target => ({ target }))), [5, 0]);
  assert.deepEqual(await signals({}, { target: {}, mode: 'async' }, '{"task":"cut',
    '{"target":nu', '{"target":"cut', '{"mode":"wait', '{"mode":"wai',
    '{"target":{"options":{"mode":"wait","target":null}},"task":"cut'), [0, 0]);
  const compact = JSON.stringify({ target: '{"model":"alpha"}', mode: 'wait', task: 'cut' }).slice(0, -2);
  assert.deepEqual(await signals(compact, JSON.stringify(compact).slice(0, -1)), [2, 2]);
  assert.deepEqual(await signals('{"target":null,"mode":"wa', '{"mode":"wait","target":'), [1, 1]);
});

test('truncated deferred calls retain complete arguments before an unfinished task', async t => {
  const file = fixture(t);
  const partial = '{"name":"delegate_task","arguments":{"target":null,"mode":"wait","task":"cut';
  const input = file('deferred.jsonl', JSON.stringify({ tool_calls: [
    mcp('tool_call', partial),
    { name: 'mcp_t3-code_tool_call', args: JSON.stringify(partial).slice(0, -1) },
    mcp('tool_call', '{"name":"delegate_task","arguments":{"options":{"target":null,"mode":"wait"},"task":"cut'),
  ] }));
  const { delegations, stallSignals } = (await readTranscript(input)).discipline;
  assert.equal(delegations.total, 3);
  assert.equal(stallSignals.malformedDelegateTargetCalls, 2);
  assert.equal(stallSignals.waitModeDelegations, 2);
});

test('compact research counts use the outer role and direct target model only', async t => {
  const file = fixture(t);
  const args = [
    '{"role":"research","target":{"model":"alpha","options":{"model":"nested"}},"task":"cut',
    '{"role":"research","target":{"options":{"model":"nested"}},"task":"cut',
    '{"role":"research","target":{"model":"beta","options":{"role":"review","x":"cut',
    '{"role":"review","target":{"model":"gamma","options":{"role":"research"}},"task":"cut',
    '{"target":{"model":"delta","options":{"role":"research"}},"task":"cut',
  ];
  const input = file('roles.jsonl', JSON.stringify({ tool_calls: args.map(arg => mcp('delegate_task', arg)) }));
  const { delegations } = (await readTranscript(input)).discipline;
  assert.deepEqual({ ...delegations.byResearchModel }, { alpha: 1, beta: 1, unknown: 1 });
  assert.equal(delegateFields(args[0]).model, 'nested');
});

test('parent wakeups time concurrent delegations in dispatch order across backends', t => {
  const file = fixture(t);
  const rows = [
    { created_at: '2026-12-10T09:00:00Z', tool_calls: [
      mcp('delegate_task', { clientRequestId: 'ag.1', role: 'review', isolation: 'worktree',
        target: { providerInstanceId: 'antigravity', model: 'gemini' } }),
      { name: 'mcp__t3_code_direct__delegate_task', args: { clientRequestId: 'cx-2', role: 'implementation',
        target: { providerInstanceId: 'codex', model: 'gpt' } } },
    ] },
    { created_at: '2026-12-10T09:00:02Z', tool_calls: [
      mcp('delegate_task', { clientRequestId: 'cl_3', role: 'test', target: { model: 'claude' } }),
    ] },
    { created_at: '2026-12-10T09:00:05.500Z', content: '<t3_code_instructions>\n' +
      'Delegated task t3:delegate-task:cx-2 (Build (part 1)) in child thread b [completed]\n' +
      'Delegated task t3:delegate-task%3Acl_3 (Test) in child thread c [cancelled]</t3_code_instructions>' },
    { created_at: '2026-12-10T09:12:00Z', content:
      '<USER_REQUEST>Delegated task t3:delegate-task%3Aag.1 (Review) in child thread a [failed]</USER_REQUEST>' },
  ];
  const input = file('parent.jsonl', rows.map(row => JSON.stringify(row)).join('\n'));
  const { runs, timingSummary } = JSON.parse(extract(input, '--json')).discipline.delegations;
  assert.deepEqual(runs.map(r => [r.clientRequestId, r.role, r.isolation, r.model, r.status, r.wallSec]), [
    ['ag.1', 'review', 'worktree', 'gemini', 'failed', 720],
    ['cx-2', 'implementation', 'shared', 'gpt', 'completed', 5.5],
    ['cl_3', 'test', 'shared', 'claude', 'cancelled', 3.5],
  ]);
  assert.equal(runs[2].startedAt, Date.parse(rows[1].created_at));
  assert.deepEqual(timingSummary, { pairedCount: 3, completedCount: 1, failedCount: 1, cancelledCount: 1,
    rejectedCount: 0, medianWallSec: 5.5, maxWallSec: 720 });
  const md = extract(input);
  assert.ok(md.includes('| clientRequestId | role | model | status | wallSec |'));
  assert.ok(md.includes('| cx-2 | implementation | gpt | completed | 5.5 |'));
  assert.doesNotMatch(md, /- (runs|timingSummary) ·|\[object Object\]/);
});

test('reused request IDs pair FIFO and only finite wall times contribute to the median', t => {
  const dispatch = created_at => ({ created_at, tool_calls: [mcp('delegate_task', { clientRequestId: 'again' })] });
  const wake = (created_at, status) => ({ created_at, content:
    'Delegated task delegate-task:again (Repeat) in child thread x [' + status + ']' });
  const rows = [dispatch('2026-12-10T09:00:00Z'), dispatch('2026-12-10T09:00:05Z'), dispatch('bad'),
    wake('2026-12-10T09:00:04Z', 'completed'), wake('2026-12-10T09:00:04Z', 'failed'),
    wake('2026-12-10T09:00:06Z', 'cancelled')];
  const input = fixture(t)('repeat.jsonl', rows.map(row => JSON.stringify(row)).join('\n'));
  const { runs, timingSummary } = JSON.parse(extract(input, '--json')).discipline.delegations;
  assert.deepEqual(runs.map(r => [r.status, r.wallSec]), [['completed', 4], ['failed', 0], ['cancelled', null]]);
  assert.deepEqual(timingSummary, { pairedCount: 3, completedCount: 1, failedCount: 1, cancelledCount: 1,
    rejectedCount: 0, medianWallSec: 2, maxWallSec: 4 });
});

test('task_status consumes one matching result-read prompt per call', t => {
  const file = fixture(t);
  const taskId = 't3:delegate-task%3Areq';
  const prompt = 'Use task_status with taskId ' + taskId + ' to read the result';
  const read = { name: 'task_status', args: { taskId } };
  const compact = mcp('task_status', '{"taskId":"' + taskId + '","extra":"truncated');
  function counts(...rows) {
    const input = file('reads.jsonl', rows.map(row => JSON.stringify(row)).join('\n'));
    const signals = JSON.parse(extract(input, '--json')).discipline.stallSignals;
    return [signals.resultReadTaskStatusCalls, signals.forbiddenTaskStatusPollingCalls];
  }
  assert.deepEqual(counts({ content: prompt }, { tool_calls: [compact] }), [1, 0]);
  assert.deepEqual(counts({ content: prompt }, { tool_calls: [read, read] }), [1, 1]);
  assert.deepEqual(counts({ content: prompt + '\n' + prompt },
    { tool_calls: [mcp('task_status', { taskId: 'other' }), compact, read, read] }), [2, 2]);
});

test('single-underscore mcp_t3-code_ prefixes and deferred tool_call wrappers normalize cleanly', t => {
  const file = fixture(t);
  const taskId = 'node:delegated-task:command%3Amcp%3Ax%3Adelegate-task%3Aag-single';
  const rows = [
    { type: 'PLANNER_RESPONSE', created_at: '2026-12-13T01:00:00Z', model: 'm',
      input_tokens: 10, cache_read_tokens: 0, output_tokens: 5, tool_calls: [
        { name: 'mcp_t3-code_orchestrator_capabilities', args: {} },
        { name: 'run_command', args: { CommandLine: 'bash ensure-codegraph.sh && bash resolve-models.sh' } },
        { name: 'mcp_t3-code_delegate_task', args: {
          clientRequestId: 'ag-single', role: 'research', isolation: 'shared',
          target: { providerInstanceId: 'antigravity', model: 'gemini-4-neon' },
        } },
        { name: 'mcp_t3-code_tool_call', args: {
          name: 'delegate_task',
          arguments: { clientRequestId: 'ag-deferred', role: 'review', isolation: 'worktree', target: { model: 'gpt-6.3-astra' } },
        } },
        { name: 'mcp_t3-code_tool_call', args: { name: 't3_thread_read', arguments: { threadId: 't1' } } },
        { name: 'mcp_t3-code_tool_call', args: { name: 'task_cancel', arguments: { taskId: 'other' } } },
        { name: 'mcp_unrelated_task_status', args: { taskId: 'ignored' } },
      ] },
    { created_at: '2026-12-13T01:00:12Z', content:
      'Delegated task ' + taskId + ' (Research) in child thread c1 [completed]. Use task_status with taskId ' + taskId + ' to read the result.' },
    { created_at: '2026-12-13T01:00:13Z', tool_calls: [
      { name: 'mcp_t3-code_task_status', args: { taskId } },
    ] },
  ];
  const input = file('antigravity-prefix.jsonl', rows.map(row => JSON.stringify(row)).join('\n'));
  const d = JSON.parse(extract(input, '--json')).discipline;
  assert.equal(d.orchestratorCapabilitiesCount, 1);
  assert.deepEqual([d.capabilitiesBeforeFirstDelegate, d.codegraphBeforeFirstDelegate, d.resolveModelsBeforeFirstDelegate], [true, true, true]);
  assert.equal(d.delegations.total, 2);
  assert.deepEqual(d.delegations.byRole, { research: 1, review: 1 });
  assert.deepEqual(d.delegations.byIsolation, { shared: 1, worktree: 1 });
  assert.deepEqual(d.delegations.byModel, { 'gemini-4-neon': 1, 'gpt-6.3-astra': 1 });
  assert.deepEqual(d.delegations.byResearchModel, { 'gemini-4-neon': 1 });
  assert.deepEqual(d.delegations.runs.map(r => [r.clientRequestId, r.status, r.wallSec]), [
    ['ag-single', 'completed', 12],
    ['ag-deferred', 'pending', null],
  ]);
  assert.deepEqual(d.stallSignals, {
    taskCancelCount: 1, threadReadCount: 1, threadWaitCount: 0, rejectedDelegateCalls: 0,
    malformedDelegateTargetCalls: 0, waitModeDelegations: 0,
    forbiddenSubagentOrSwarmCalls: 0, forbiddenTaskStatusPollingCalls: 0,
    resultReadTaskStatusCalls: 1,
  });
  assert.equal(d.topTools.mcp_unrelated_task_status, 1);
});

test('skill budget normalizes CRLF for character and token counts but preserves byte size', async t => {
  const file = fixture(t);
  const transcript = file('empty.jsonl', '');
  const lf = '中文\nABC\n';
  for (const text of [lf, lf.replaceAll('\n', '\r\n')]) {
    const path = file('skill.md', text);
    const { skillBudget } = await readTranscript(transcript, 'budget', path);
    assert.deepEqual(skillBudget, { path, lines: 2, chars: 7, bytes: Buffer.byteLength(text), maxLineChars: 3, estTokens: 3 });
  }
});

async function editMetrics(t, ...rows) {
  const path = fixture(t)('edits.jsonl', rows.map(row => JSON.stringify(row)).join('\n'));
  return (await readTranscript(path)).discipline.orchestratorEdits;
}

test('three-line replacements count once, with normalized paths and no unrelated MCP writes', async t => {
  const three = 'one\r\ntwo\r\nthree\r\n';
  const edits = await editMetrics(t, { tool_calls: [
    { name: 'Edit', args: { file_path: 'src/app.ts', old_string: three, new_string: three } },
    { name: 'WRITE_FILE', args: { Path: './src\\other\\..\\app.ts', Content: three } },
    { name: 'replace_file_content', args: { TargetFile: 'docs/guide.md', TargetContent: three, ReplacementContent: '' } },
    { name: 'edit_file', args: { Replacement: 'a\nb\nc\nd' } },
    { name: 'Write', args: { path: '  ', content: 'a\nb\nc\nd' } },
    { name: 'call_mcp_tool', args: { ServerName: 'other', ToolName: 'Edit', Arguments: { Path: 'ignored' } } },
    { name: 'mcp__other__write_file', args: { Path: 'ignored' } },
  ] });
  assert.deepEqual(edits, { directRepoEditCalls: 3, bigRepoEditCalls: 0, bigRepoEditsAtHighContext: 0,
    editedRepoFiles: ['src/app.ts', 'docs/guide.md'] });
});

test('edit sizes use the larger side of each change and sum chunks within a single call', async t => {
  const four = 'a\nb\nc\nd\n';
  const edits = await editMetrics(t, { tool_calls: [
    { name: 'edit_file', args: { Path: 'src/add.ts', Target: '', Replacement: four } },
    { name: 'edit_file', args: { Path: 'src/remove.ts', Target: four, Replacement: '' } },
    { name: 'replace_file_content', args: { TargetFile: 'docs/guide.md', TargetContent: four, ReplacementContent: 'x' } },
    { name: 'write_file', args: { path: 'assets/hero.svg', content: four } },
    { name: 'MultiEdit', args: { file_path: 'src/app.ts', edits: [
      { old_string: '1\n2', new_string: '1' }, { old_string: '', new_string: '3\n4' },
    ] } },
    { name: 'multi_replace_file_content', args: { TargetFile: 'src/theme.ts', ReplacementChunks: [
      { TargetContent: 'a', ReplacementContent: '1\n2\n3' }, { TargetContent: 'b', ReplacementContent: '' },
    ] } },
    { name: 'NotebookEdit', args: { notebook_path: 'docs/demo.ipynb', Path: 'ignored', new_source: four } },
  ] });
  assert.deepEqual(edits, { directRepoEditCalls: 7, bigRepoEditCalls: 7, bigRepoEditsAtHighContext: 0,
    editedRepoFiles: ['src/add.ts', 'src/remove.ts', 'docs/guide.md', 'assets/hero.svg', 'src/app.ts',
      'src/theme.ts', 'docs/demo.ipynb'] });
});

test('temporary path segments are excluded after normalization, repository artifacts are visible', async t => {
  const excluded = ['/private/var/folders/ab/cd/T/run.mjs', 'AppData/Local/Temp/file.mjs', './AppData/Local/Temp/run.mjs'];
  const ignored = await editMetrics(t, { input_tokens: 200000, tool_calls: excluded.map(path =>
    ({ name: 'Write', args: { path, content: '1\n2\n3\n4' } })) });
  assert.deepEqual(ignored, { directRepoEditCalls: 0, bigRepoEditCalls: 0, bigRepoEditsAtHighContext: 0, editedRepoFiles: [] });
  const paths = ['brain/plan', 'scratch/notes', '.gemini/file', 'logs/.tmp/run', 'tmp/round-1/capture.mjs',
    'src/../tmp/out', '/tmp/shot', '/private/tmp/shot', '/var/folders/a/b', 'C:\\Temp\\AppData\\Local\\Temp\\x.txt',
    'src/tmp-helper.ts', 'bench-output/shot.png', 'docs/guide.md', 'tmp/../assets/hero.svg'];
  const edits = await editMetrics(t, { tool_calls: paths.map(path => ({ name: 'Write', args: { path, content: '1\n2\n3\n4' } })) });
  assert.deepEqual(edits, { directRepoEditCalls: 4, bigRepoEditCalls: 4, bigRepoEditsAtHighContext: 0,
    editedRepoFiles: ['src/tmp-helper.ts', 'bench-output/shot.png', 'docs/guide.md', 'assets/hero.svg'] });
});

test('apply_patch ignores temporary blocks and diff headers preceding the first hunk', async t => {
  const temp = '*** Add File: tmp/run/shot.txt\n+1\n+2\n+3\n+4';
  const small = ['*** Begin Patch', temp, '*** Update File: src/app.ts', '--- before', '+++ after',
    '@@', '-a', '-b', '-c', '+x', '+y', '+z', '*** End Patch'].join('\r\n');
  const large = ['*** Begin Patch', '*** Update File: ./src/app.ts', '-a', '-b', '+x', temp,
    '*** Add File: docs/guide.md', '+c', '+d', '*** Delete File: src/old.ts', '*** End Patch'].join('\n');
  const edits = await editMetrics(t, { tool_calls: [
    { name: 'apply_patch', args: { input: small } }, { name: 'apply_patch', args: { patch: large } },
    { name: 'APPLY_PATCH', args: large }, { name: 'apply_patch', args: temp },
  ] });
  assert.deepEqual(edits, { directRepoEditCalls: 3, bigRepoEditCalls: 2, bigRepoEditsAtHighContext: 0,
    editedRepoFiles: ['src/app.ts', 'docs/guide.md', 'src/old.ts'] });
});

test('apply_patch recovers an unterminated JSON string at high context', async t => {
  const patch = '*** Begin Patch\n*** Add File: src/add.ts\n+1\n+2\n+3\n+4\n*** End Patch';
  const args = JSON.stringify(patch).slice(0, -1);
  const edits = await editMetrics(t, { input_tokens: 200000, tool_calls: [{ name: 'apply_patch', args }] });
  assert.deepEqual(edits, { directRepoEditCalls: 1, bigRepoEditCalls: 1, bigRepoEditsAtHighContext: 1,
    editedRepoFiles: ['src/add.ts'] });
});

test('apply_patch records both repository paths on moves but counts changed lines once', async t => {
  for (const [source, dest, changes, files, big] of [
    ['tmp/g.ts', 'src/g.ts', '+1\n+2\n+3\n+4', ['src/g.ts'], 1],
    ['src/a.ts', 'src/b.ts', '+1\n+2', ['src/a.ts', 'src/b.ts'], 0],
  ]) {
    const args = `*** Begin Patch\n*** Update File: ${source}\n*** Move to: ${dest}\n@@\n${changes}\n*** End Patch`;
    const edits = await editMetrics(t, { tool_calls: [{ name: 'apply_patch', args }] });
    assert.deepEqual(edits, { directRepoEditCalls: 1, bigRepoEditCalls: big, bigRepoEditsAtHighContext: 0,
      editedRepoFiles: files });
  }
});

test('apply_patch counts repeated +/- prefixes as content and sums separate hunk maxima', async t => {
  for (const changes of ['+++a\n+b\n+c\n+d', '@@\n---a\n-b\n-c\n-d', '@@ first\n-a\n-b\n@@ second\n+c\n+d']) {
    const args = `*** Begin Patch\n*** Update File: src/app.ts\n${changes}\n*** End Patch`;
    const edits = await editMetrics(t, { tool_calls: [{ name: 'apply_patch', args }] });
    assert.deepEqual(edits, { directRepoEditCalls: 1, bigRepoEditCalls: 1, bigRepoEditsAtHighContext: 0,
      editedRepoFiles: ['src/app.ts'] }, changes);
  }
});

test('high context tracks the current planner and following generic calls, resetting after compaction', async t => {
  const tool_calls = [{ name: 'Write', args: { file_path: 'src/app.ts', content: 'a\nb\nc\nd' } }];
  const edits = await editMetrics(t,
    { type: 'GENERIC', tool_calls },
    { type: 'PLANNER_RESPONSE', input_tokens: 199999, output_tokens: 200, tool_calls },
    { type: 'PLANNER_RESPONSE', input_tokens: '50000', cache_read_tokens: '150000', tool_calls },
    { type: 'GENERIC', input_tokens: 0, tool_calls },
    { input_tokens: 50000, tool_calls }, { type: 'GENERIC', tool_calls });
  assert.deepEqual(edits, { directRepoEditCalls: 6, bigRepoEditCalls: 6, bigRepoEditsAtHighContext: 2,
    editedRepoFiles: ['src/app.ts'] });
});

test('compact edit arguments retain complete and partial strings, including escaped line breaks', async t => {
  const partialWrite = '{"file_path":"docs/guide.md","content":"a\\r\\nb\\r\\nc\\r\\nd';
  const edits = await editMetrics(t, { tool_calls: [
    { name: 'edit_file', args: '{"Path":"src/app.ts","Target":"a\\nb\\nc\\nd","Replacement":"x' },
    { name: 'write_file', args: JSON.stringify(partialWrite).slice(0, -1) },
    mcp('tool_call', { name: 'Edit', arguments: '{"path":"src/theme.ts","new_string":"a\\nb\\nc\\nd' }),
    { name: 'write_file', args: '{"Content":"a\\nb\\nc\\nd","Path":"assets/he' },
    { name: 'write_file', args: '{"Content":"a\\nb\\nc\\nd' },
  ] });
  assert.deepEqual(edits, { directRepoEditCalls: 4, bigRepoEditCalls: 4, bigRepoEditsAtHighContext: 0,
    editedRepoFiles: ['src/app.ts', 'docs/guide.md', 'src/theme.ts', 'assets/he'] });
});

test('compact multi-edits sum chunk maxima even when the last replacement is truncated', async t => {
  const multi = JSON.stringify({ file_path: 'src/app.ts', edits: [
    { old_string: 'a\nb', new_string: 'x' }, { old_string: '', new_string: 'c\nd' },
  ] }).slice(0, -1);
  const chunks = JSON.stringify({ TargetFile: 'src/app.ts', ReplacementChunks: [
    { TargetContent: 'a\nb', ReplacementContent: '"}],{\\', metadata: { nested: {} } },
    { TargetContent: '', ReplacementContent: 'c\nd-truncated' },
  ] });
  const partialEdits = JSON.stringify([{ old_string: 'a\nb', new_string: 'x' }, { old_string: '', new_string: 'c\nd' }]).slice(0, -1);
  for (const [name, args] of [
    ['MultiEdit', multi], ['MultiEdit', { file_path: 'src/app.ts', edits: partialEdits }],
    ['multi_replace_file_content', chunks.slice(0, chunks.indexOf('-truncated'))],
  ]) {
    const edits = await editMetrics(t, { input_tokens: 200000, tool_calls: [{ name, args }] });
    assert.deepEqual(edits, { directRepoEditCalls: 1, bigRepoEditCalls: 1, bigRepoEditsAtHighContext: 1,
      editedRepoFiles: ['src/app.ts'] }, name);
  }
});

test('compact edits ignore nested metadata and do not sum both sides of a replacement', async t => {
  const args = JSON.stringify({ file_path: 'src/app.ts', edits: [
    { old_string: 'a\nb', new_string: 'x\ny', metadata: { new_string: '1\n2\n3\n4' } },
    { old_string: 'c', new_string: 'z' },
  ] }).slice(0, -1);
  const edits = await editMetrics(t, { input_tokens: 200000, tool_calls: [{ name: 'MultiEdit', args }] });
  assert.deepEqual(edits, { directRepoEditCalls: 1, bigRepoEditCalls: 0, bigRepoEditsAtHighContext: 0,
    editedRepoFiles: ['src/app.ts'] });
});

test('complete and compact write/edit arguments preserve formatted JSON as file text', async t => {
  const json = '{\n  "a": 1,\n  "b": 2\n}';
  for (const [name, field] of [['write_file', 'Content'], ['edit_file', 'Replacement']]) {
    const obj = { Path: 'src/data.json', [field]: json };
    for (const args of [obj, JSON.stringify(obj).slice(0, -1)]) {
      const edits = await editMetrics(t, { tool_calls: [{ name, args }] });
      assert.deepEqual(edits, { directRepoEditCalls: 1, bigRepoEditCalls: 1, bigRepoEditsAtHighContext: 0,
        editedRepoFiles: ['src/data.json'] }, name);
    }
  }
});

test('Markdown compares edit scalars only and accepts reports from before edit tracking', t => {
  const file = fixture(t);
  const call = { name: 'Write', args: { file_path: 'src/app.ts', content: 'a\nb\nc\nd' } };
  const a = extract(file('a.jsonl', JSON.stringify({ tool_calls: [call] })), '--json');
  const b = extract(file('b.jsonl', JSON.stringify({ input_tokens: 200000, tool_calls: [call, call,
    { name: 'Edit', args: { path: 'docs/guide.md', new_string: 'x' } }] })), '--json');
  const right = file('b.json', b);
  const md = extract('--compare', file('a.json', a), right);
  assert.match(md, /Δ B−A/);
  assert.match(md, /directRepoEditCalls \| 1 \| 3 \| 2/);
  assert.match(md, /bigRepoEditCalls \| 1 \| 2 \| 1/);
  assert.match(md, /bigRepoEditsAtHighContext \| 0 \| 2 \| 2/);
  assert.doesNotMatch(md, /editedRepoFiles|src\/app\.ts|\[object Object\]/);
  const legacy = JSON.parse(a);
  delete legacy.discipline.orchestratorEdits;
  assert.match(extract('--compare', file('legacy.json', JSON.stringify(legacy)), right), /directRepoEditCalls \| — \| 3 \| —/);
});

test('issue #5: transcript distinguishes historical reads and unchecked previews from fresh captures', t => {
  const file = fixture(t);
  const transcript = (name, calls) => file(name, calls.map(call => JSON.stringify({
    type: 'PLANNER_RESPONSE', tool_calls: [call],
  })).join('\n'));
  const benchImage = 'bench-output/pc-1280-showroom.png';
  const showcase = 'assets/showcase-desktop-dark.png';
  const capture = { name: 'run_command', args: {
    command: 'vite preview & playwright screenshot http://localhost:4173 tmp/round-7/page.png',
  } };
  const stale = transcript('old.jsonl', [
    { name: 'read_file', args: { Path: benchImage } },
    { name: 'Read', args: { file_path: showcase } },
    { name: 'READ_FILE', args: { path: benchImage } },
    { name: 'Read', args: { path: 'bench-output/scorecard.json' } },
    { name: 'Read', args: { path: 'assets/icon.png' } },
    capture,
  ]);
  const fresh = transcript('new.jsonl', [
    { name: 'run_command', args: { CommandLine: 'npm run build' } },
    capture,
    { name: 'Read', args: { path: 'tmp/round-7/page.png' } },
  ]);
  const a = extract(stale, '--json'), b = extract(fresh, '--json');
  assert.deepEqual(JSON.parse(a).discipline.visualEvidence, {
    staleVisualAssetReads: 3, staleVisualAssetPaths: [benchImage, showcase],
    liveCaptureRuns: 1, previewCaptureWithoutBuildRuns: 1,
  });
  assert.deepEqual(JSON.parse(b).discipline.visualEvidence, {
    staleVisualAssetReads: 0, staleVisualAssetPaths: [], liveCaptureRuns: 1, previewCaptureWithoutBuildRuns: 0,
  });
  const md = extract('--compare', file('old.json', a), file('new.json', b));
  assert.match(md, /staleVisualAssetReads \| 3 \| 0 \| -3/);
  assert.match(md, /liveCaptureRuns \| 1 \| 1 \| 0/);
  assert.match(md, /previewCaptureWithoutBuildRuns \| 1 \| 0 \| -1/);
  assert.doesNotMatch(md, /staleVisualAssetPaths|\[object Object\]/);
});

test('preview safeguards are scoped to each transcript and respect command order', t => {
  const file = fixture(t);
  const capture = 'chromium --screenshot dist/index.html';
  const preview = 'vite preview & playwright screenshot http://localhost:4173 tmp/page.png';
  for (const [commands, runs, unchecked] of [
    [['pnpm dev', preview, capture], 2, 2],
    [['git diff --stat dist/', 'stat README.md', capture], 1, 1],
    [[`stat README.md && ${capture}`], 1, 1],
    [[`stat src/build.ts && ${capture}`], 1, 1],
    [['vite preview --port 4173', 'playwright screenshot http://localhost:4173 tmp/page.png'], 1, 1],
    [['pnpm dev', 'playwright screenshot http://localhost:5173 tmp/page.png'], 1, 0],
    [[`${capture} && vite build`, 'puppeteer preview()'], 2, 1],
    [[`${capture} && stat dist/index.html`, preview], 2, 1],
    [['stat dist/index.html', capture], 1, 0],
    [[`stat build/index.html && ${capture}`], 1, 0],
    [["fs.statSync('dist/index.html')", preview], 1, 0],
    [['vite build && playwright screenshot dist/index.html'], 1, 0],
  ]) {
    const rows = commands.map(command => JSON.stringify({ type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'run_command', args: { command } }] }));
    const report = JSON.parse(extract(file('preview.jsonl', rows.join('\n')), '--json'));
    assert.equal(report.discipline.visualEvidence.liveCaptureRuns, runs, commands.join('\n'));
    assert.equal(report.discipline.visualEvidence.previewCaptureWithoutBuildRuns, unchecked, commands.join('\n'));
  }
});

test('truncated Vite preview imports count even when the preview call is missing', t => {
  const file = fixture(t);
  for (const CommandLine of [
    `node --input-type=module -e "import { preview } from 'vite'; import { chromium } from 'playwright';`,
    `node - <<'EOF'\nimport { chromium } from 'playwright-core';\nimport { preview } from 'vite';`,
    `"node - <<'EOF'\\nimport { chromium } from 'playwright-core';\\nimport { preview } from 'vite';`,
    JSON.stringify('node - <<EOF\nchromium.screenshot(); preview()\nEOF').slice(0, -5),
    'node - <<EOF | cat\nchromium.screenshot(); preview()\nEOF',
  ]) {
    const tool_calls = [{ name: 'run_command', args: { CommandLine } }];
    const report = JSON.parse(extract(file('truncated.jsonl', JSON.stringify({ tool_calls })), '--json'));
    assert.equal(report.discipline.visualEvidence.liveCaptureRuns, 1, CommandLine);
    assert.equal(report.discipline.visualEvidence.previewCaptureWithoutBuildRuns, 1, CommandLine);
  }
});

test('written capture scripts count at execution and respect preceding build checks', t => {
  const file = fixture(t);
  const content = `import { preview } from 'vite';\nimport { chromium } from 'playwright';`;
  const write = { name: 'write_file', args: { Path: 'tmp/capture-review.mjs', Content: content } };
  const shell = command => ({ name: 'Bash', args: { command } });
  const run = shell('node tmp/capture-review.mjs');
  for (const [calls, runs, unchecked] of [
    [[write, run], 1, 1],
    [[write, shell('npm run build'), run], 1, 0],
    [[write, shell('npm run build && node "tmp/capture-review.mjs"')], 1, 0],
    [[write, shell('cd tmp && node capture-review.mjs && npm run build')], 1, 1],
    [[write, shell('cat tmp/capture-review.mjs'), shell('node tmp/capture-review.mjs.bak')], 0, 0],
    [[write, { name: 'WRITE_FILE', args: { path: 'tmp/capture-review.mjs', content: 'console.log(1)' } }, run], 0, 0],
    [[{ name: 'Write', args: { file_path: 'tmp/page shot.mjs', content: 'playwright.screenshot()' } },
      shell('node "tmp/page shot.mjs"')], 1, 0],
  ]) {
    const rows = calls.map(call => JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [call] }));
    const report = JSON.parse(extract(file('script.jsonl', rows.join('\n')), '--json'));
    assert.equal(report.discipline.visualEvidence.liveCaptureRuns, runs, rows.join('\n'));
    assert.equal(report.discipline.visualEvidence.previewCaptureWithoutBuildRuns, unchecked, rows.join('\n'));
  }
});

test('capture metrics resolve scripts and evaluate shell segments in order', async t => {
  const file = fixture(t);
  const preview = 'chromium.screenshot(); preview()';
  const write = (Path, Content = 'chromium.screenshot()') => ({ name: 'write_file', args: { Path, Content } });
  const shell = command => ({ name: 'Bash', args: { command } });
  const siblings = [write('a/c.mjs', preview), write('b/c.mjs')];
  const mixed = [write('a.mjs'), write('b.mjs', preview)];
  for (const [label, calls, expected] of [
    ['cd selects the preview script', [...siblings, shell('cd a && node c.mjs')], [1, 1]],
    ['cd selects the ordinary script', [...siblings, shell('cd b && node c.mjs')], [1, 0]],
    ['cd does not fall back to another directory basename', [write('b/c.mjs', preview), write('a/c.mjs', '{}'), shell('cd a && node c.mjs')], [0, 0]],
    ['relative cd changes stay within one call', [...siblings, shell('cd a && cd ../b && node c.mjs'), shell('node c.mjs')], [2, 1]],
    ['ambiguous basename retains preview risk', [...siblings, shell('node c.mjs')], [1, 1]],
    ['syntax checks and file reads do not execute scripts', [write('tmp/c.mjs', preview),
      ...['node --check', 'node -c', 'bash -n', 'sh -n', 'python -m py_compile'].map(cmd => shell(`${cmd} tmp/c.mjs`)),
      shell('cat tmp/playwright-screenshot.mjs')], [0, 0]],
    ['build between captures checks only the later preview', [...mixed, shell('node a.mjs && npm run build && node b.mjs')], [1, 0]],
    ['later build cannot clear an unchecked preview', [...mixed, shell('node b.mjs; vite build\nnode a.mjs')], [1, 1]],
    ['JSON text overwrites a capture script', [write('tmp/c.mjs', preview), write('tmp/c.mjs', '{}'), shell('node tmp/c.mjs')], [0, 0]],
    ['overwritten filename does not act as inline code', [write('tmp/playwright-screenshot.mjs', preview),
      write('tmp\\playwright-screenshot.mjs', '{}'), shell('node tmp/playwright-screenshot.mjs')], [0, 0]],
    ['escaped spaces match', [write('tmp/a b.mjs', preview), shell('node ./tmp/a\\ b.mjs')], [1, 1]],
    ['equivalent paths invalidate both scripts', [write('tmp/a b.mjs'), write('tmp/c.mjs'),
      write('./tmp/a\\ b.mjs', '0'), write('tmp/./c.mjs', '0'), shell('node "tmp/a b.mjs" || node tmp/c.mjs')], [0, 0]],
    ['search does not start a preview server', [write('a.mjs'), shell(`rg "import { preview } from 'vite'" src`), shell('node a.mjs')], [1, 0]],
    ['quoted separators stay inside search text', [write('a.mjs'), shell('grep "x; vite preview && node a.mjs" src'), shell('node a.mjs')], [1, 0]],
  ]) {
    await t.test(label, async () => {
      const report = await readTranscript(file('capture.jsonl', JSON.stringify({ tool_calls: calls })));
      const { liveCaptureRuns, previewCaptureWithoutBuildRuns } = report.discipline.visualEvidence;
      assert.deepEqual([liveCaptureRuns, previewCaptureWithoutBuildRuns], expected);
    });
  }
});

test('visual evidence tracks image reads and shell commands across backends', t => {
  const file = fixture(t);
  const path = 'assets/screenshots/desktop.png';
  const tool_calls = [
    { name: 'view_image', args: { path } },
    { name: 'view_image', args: { path: 'tmp/round-7/docs/page.png' } },
    { name: 'Bash', args: { command: 'chromium --screenshot dist/index.html' } },
    { name: 'exec_command', args: { cmd: 'pnpm run build' } },
    { name: 'shell_command', args: { command: 'playwright screenshot dist/index.html' } },
  ];
  const report = JSON.parse(extract(file('tools.jsonl', JSON.stringify({ tool_calls })), '--json'));
  assert.deepEqual(report.discipline.visualEvidence, {
    staleVisualAssetReads: 1, staleVisualAssetPaths: [path],
    liveCaptureRuns: 2, previewCaptureWithoutBuildRuns: 1,
  });
});

test('delegations without clientRequestId pair via returned taskId or fallback wakeup title', t => {
  const file = fixture(t);
  const tidA = 'node:delegated-task:command%3Amcp%3Ax%3Adelegate-task%3Auuid-logic-1';
  const tidB = 'node:delegated-task:command%3Amcp%3Ax%3Adelegate-task%3Auuid-global-2';
  const tidC = 'node:delegated-task:command%3Amcp%3Ax%3Adelegate-task%3Auuid-title-3';
  const rows = [
    { type: 'PLANNER_RESPONSE', created_at: '2026-12-13T03:00:00Z', model: 'lead',
      input_tokens: 10, cache_read_tokens: 0, output_tokens: 5, tool_calls: [
        { name: 'mcp_t3-code_delegate_task', args: {
          title: 'Dual-blind logic (A+B)', role: 'review', target: { model: 'gpt-6.3-astra' },
        } },
        { name: 'mcp_t3-code_delegate_task', args: {
          title: 'Dual-blind global (A+B)', role: 'review', target: { model: 'gemini-4-neon' },
        } },
      ] },
    { type: 'GENERIC', created_at: '2026-12-13T03:00:01Z', content: JSON.stringify({
      taskId: tidB, childThreadId: 'c2', link: '[Dual-blind global (A+B)](t3-thread://v2/x)', model: 'gemini-4-neon',
    }) },
    { type: 'GENERIC', created_at: '2026-12-13T03:00:01Z', content: JSON.stringify({
      taskId: tidA, childThreadId: 'c1', link: '[Dual-blind logic (A+B)](t3-thread://v2/y)', model: 'gpt-6.3-astra',
    }) },
    { type: 'USER_INPUT', created_at: '2026-12-13T03:00:40Z', content:
      'Delegated task ' + tidA + ' (Dual-blind logic (A+B)) in child thread c1 [completed]' },
    { type: 'USER_INPUT', created_at: '2026-12-13T03:01:00Z', content:
      'Delegated task ' + tidB + ' (Dual-blind global (A+B)) in child thread c2 [failed]' },
    { type: 'PLANNER_RESPONSE', created_at: '2026-12-13T03:02:00Z', model: 'lead',
      input_tokens: 10, cache_read_tokens: 0, output_tokens: 5, tool_calls: [
        { name: 'mcp_t3-code_delegate_task', args: {
          title: 'Title-only fallback fix', role: 'implementation', target: { model: 'gpt-6.3-astra' },
        } },
      ] },
    { type: 'USER_INPUT', created_at: '2026-12-13T03:02:15Z', content:
      'Delegated task ' + tidC + ' (Title-only fallback fix) in child thread c3 [completed]' },
  ];
  const input = file('no-client-id.jsonl', rows.map(row => JSON.stringify(row)).join('\n'));
  const { runs, timingSummary } = JSON.parse(extract(input, '--json')).discipline.delegations;
  assert.deepEqual(runs.map(r => [r.clientRequestId, r.model, r.status, r.wallSec]), [
    [null, 'gpt-6.3-astra', 'completed', 40],
    [null, 'gemini-4-neon', 'failed', 60],
    [null, 'gpt-6.3-astra', 'completed', 15],
  ]);
  assert.deepEqual(timingSummary, {
    pairedCount: 3, completedCount: 2, failedCount: 1, cancelledCount: 0,
    rejectedCount: 0, medianWallSec: 40, maxWallSec: 60,
  });
  const md = extract(input);
  assert.ok(md.includes('| uuid-logic-1 | review | gpt-6.3-astra | completed | 40 |'));
  assert.ok(md.includes('| uuid-global-2 | review | gemini-4-neon | failed | 60 |'));
  assert.ok(md.includes('| uuid-title-3 | implementation | gpt-6.3-astra | completed | 15 |'));
});

test('empty and late checks, append-only LF JSONL and Markdown B minus A', t => {
  const file = fixture(t);
  const out = file('reports.jsonl');
  const empty = file('empty.jsonl', '');
  const late = file('late.jsonl', JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 35,
    tool_calls: [{ name: 'delegate_task', args: { role: 'review' } }, mcp('orchestrator_capabilities'),
      { name: 'run_command', args: { CommandLine: 'ensure-codegraph.sh && resolve-models.sh' } }] }));
  const a = extract(empty, '--label', 'base', '--out', out, '--json');
  const b = extract(late, '--label', 'next', '--out', out, '--json');
  const raw = readFileSync(out, 'utf8');
  assert.equal(raw, [a, b].map(s => JSON.stringify(JSON.parse(s)) + '\n').join(''));
  for (const key of ['capabilitiesBeforeFirstDelegate', 'codegraphBeforeFirstDelegate', 'resolveModelsBeforeFirstDelegate']) {
    assert.equal(JSON.parse(a).discipline[key], null);
    assert.equal(JSON.parse(b).discipline[key], false);
  }
  assert.equal(JSON.parse(a).tokens.cacheHitRatio, 0);
  assert.match(extract(empty), /plannerTurns/);
  const markdown = extract('--compare', file('a.json', a), file('b.json', b));
  assert.match(markdown, /base \| next/);
  assert.match(markdown, /totalTokens \| 0 \| 35 \| 35/);
});

test('all five cases have specs, matching patches and valid post-image ranges', () => {
  assert.deepEqual(bench.map(c => c.defects.length), [1, 2, 2, 0, 0]);
  for (const { caseId, defects } of bench) {
    const read = path => readFileSync(join(benchDir, caseId, path), 'utf8');
    assert.ok(read('spec.md').trim());
    const patch = read('patch.diff');
    assert.match(patch, /^diff --git /);
    for (const d of defects) {
      assert.ok(patch.includes('+++ b/' + d.file));
      const lines = read('files/' + d.file).trimEnd().split('\n');
      assert.ok(d.lineRange[1] <= lines.length);
      assert.ok(d.mechanism);
    }
  }
});

test('injected behavior is observable and both clean controls preserve their contracts', async () => {
  const sessions = new Map([['s', { userId: 1, tenantId: 'a', expiresAt: 2 }]]);
  assert.ok(refresh(sessions, { userId: 1, tenantId: 'b' }, 's', 1));
  const ledger = new Ledger(1);
  await Promise.all([reserve(ledger, 1), reserve(ledger, 1)]);
  assert.equal(await ledger.available(), -1);
  let tries = 0;
  assert.equal(await readBalance({ async fetch() { tries++; throw Error('offline'); }, cached: () => 5 }), 5);
  assert.equal(tries, 3);
  const messages = [];
  const report = publish({ id: 'x', period: '2026-12', totalCents: 9 }, { notify: false }, r => messages.push(r));
  assert.equal(messages.length, 1);
  assert.equal(report.total_cents, undefined);
  assert.equal(report.totalCents, 9);
  assert.deepEqual(distinctTags(Object.freeze([' A ', 'a', '', 'B'])), [' A ', 'B']);
  const ticket = { ownerId: 0, status: 'open' };
  const input = Object.freeze([ticket, { ownerId: null, status: 'open' }, { ownerId: 0, status: 'closed' }]);
  const result = ticketsForOwner(input, 0);
  assert.equal(result.length, 1);
  assert.equal(result[0], ticket);
});

const finding = (file, line, severity = 'P1', title = '') => ({ file, line, severity, title, description: '' });

test('strict scoring rejects irrelevant findings at all eleven golden locations', t => {
  const write = fixture(t);
  for (const suite of [bench, loadBench(join(root, 'tier-r-hard-bench'))]) {
    const cases = Object.fromEntries(suite.map(c => [c.caseId,
      c.defects.map(d => finding(d.file, d.lineRange[0], 'P1', 'Only the comment is too long'))]));
    const count = suite.flatMap(c => c.defects).length;
    const strict = score(suite, { cases });
    assert.equal(strict.tp, 0);
    assert.equal(strict.fn, count);
    assert.equal(strict.pending, count);
    assert.equal(score(suite, { cases }, undefined, 'legacy').tp, count);
    const file = write('wrong.json', JSON.stringify({ label: 'wrong', cases }));
    const args = ['--bench', suite === bench ? benchDir : join(root, 'tier-r-hard-bench')];
    const run = (...options) => cli('score-review-bench', ...args, ...options);
    const pair = JSON.parse(run('--compare', file, file, '--strict', '--json'));
    assert.equal(pair.unionRecall, 0);
    assert.deepEqual(pair.sharedCatches, []);
    assert.equal(JSON.parse(run('--compare', file, file, '--legacy', '--json')).unionRecall, 1);
    assert.match(run('--pred', file), /location_only/);
    assert.equal(JSON.parse(run('--pred', file, '--legacy', '--json')).tp, count);
  }
});

test('strict keywords distinguish identifiers from substrings inside unrelated words', () => {
  const item = bench[1];
  const run = (title, mode) => score([item], { cases: { [item.caseId]: [finding('quota.js', 8, 'P1', title)] } }, undefined, mode);
  assert.equal(run('quota trace logging typo').tp, 0);
  assert.equal(run('quota trace logging typo', 'legacy').tp, 1);
  assert.equal(run('Quota 并发导致重复扣款').tp, 1);
});

test('weak and independent findings never displace a strict match or earn recall', () => {
  const item = bench[0];
  const d = item.defects[0];
  const hit = finding(d.file, d.lineRange[0], d.severity, d.keywords.slice(0, 2).join(' '));
  const cases = { [item.caseId]: [
    { ...hit, title: 'comments' }, { ...hit, line: 999 }, { ...hit, file: 'other.js' },
    hit, hit, { ...hit, severity: 'P2' },
  ] };
  const result = score([item], { cases });
  const c = result.perCase[item.caseId];
  assert.deepEqual([result.tp, result.fp, result.fn, result.pending, result.independent, result.p2Count],
    [1, 4, 0, 2, 1, 1]);
  assert.deepEqual(c.pending.map(x => [x.index, x.reason]), [[0, 'location_only'], [1, 'keywords_only']]);
  assert.deepEqual(c.independentIndices, [2]);
  assert.deepEqual(c.duplicateIndices, [4]);
  assert.equal(c.matches[0].index, 3);
});

test('perfect predictions and clean case FPR independent of P2 and duplicate FPs', () => {
  const cases = Object.fromEntries(bench.map(c => [c.caseId,
    c.defects.map(d => finding(d.file, d.lineRange[0], d.severity, d.keywords.join(' ')))]));
  const perfect = score(bench, { cases });
  assert.deepEqual([perfect.tp, perfect.precision, perfect.recall, perfect.f1, perfect.cleanCaseFPR], [5, 1, 1, 1, 0]);
  cases[bench[3].caseId].push(finding('tags.js', 1), finding('tags.js', 2, 'P0'));
  cases[bench[4].caseId].push(finding('tickets.js', 8, 'P2'));
  const r = score(bench, { cases });
  assert.deepEqual([r.fp, r.cleanCases, r.cleanCasesWithFP, r.cleanCaseFPR, r.p2Count], [2, 2, 1, 0.5, 1]);
});

test('legacy: match by path segment and line or keywords, prefer severity then proximity, count duplicates', () => {
  const run = (...findings) => score(bench, { cases: { [bench[0].caseId]: findings } }, undefined, 'legacy').perCase[bench[0].caseId];
  assert.equal(run(finding('session.js', 5)).tp, 1);
  assert.equal(run(finding('session.js', 14)).tp, 0);
  assert.equal(run(finding('othersession.js', 8, 'P0', 'tenant refresh')).tp, 0);
  assert.equal(run(finding('C:\\app\\src\\session.js', 99, 'P0', 'TeNaNt REFRESH')).tp, 1);
  assert.equal(run(finding('session.js', 99, 'P0', 'tenant TENANT')).tp, 0);
  const r = run(finding('session.js', 8), finding('session.js', 13, 'P0'), finding('session.js', 11, 'P0'));
  assert.deepEqual([r.tp, r.fp, r.matches[0].index], [1, 2, 2]);
});

test('single and blind-pair CLI reports distinguish unique and shared catches', () => {
  const logic = sample('logic'), global = sample('global');
  const a = JSON.parse(review('--pred', logic, '--json'));
  assert.deepEqual([a.recall, a.tp, a.fp, a.p2Count], [0.6, 3, 0, 1]);
  const pair = JSON.parse(review('--compare', logic, global, '--label-a', 'A', '--label-b', 'B', '--json'));
  assert.deepEqual([pair.a.label, pair.b.label, pair.b.recall, pair.unionRecall], ['A', 'B', 0.6, 1]);
  assert.deepEqual(pair.sharedCatches, ['R01-auth-bypass/tenant']);
  assert.deepEqual(pair.uniqueCatchesA, ['R02-concurrency-race/quota', 'R02-concurrency-race/retry']);
  assert.deepEqual(pair.uniqueCatchesB, ['R03-cross-module-contract/notify', 'R03-cross-module-contract/schema']);
  assert.match(review('--compare', logic, global), /unionRecall .*100\.0%/);
});

function behaviorFixture(t) {
  const write = fixture(t);
  const cases = {};
  const put = (id, rows, passed = true) => {
    const transcript = id + '.jsonl';
    write(transcript, rows.map(row => JSON.stringify(row)).join('\n'));
    cases[id] = { transcript, passed, evidence: 'synthetic outcome' };
  };
  const save = label => write(label + '.json', JSON.stringify({ label, cases }));
  return { cases, put, save };
}

const answer = text => item(20, { type: 'message', role: 'assistant', phase: 'final_answer',
  content: [{ type: 'output_text', text }] });
const readTool = invoke(0, 'read', 'read_file', { path: 'src/test.js' });
const startReview = (n, model = 'gpt-6.3-astra') => invoke(n, 'review-' + n, 'delegate_task', {
  clientRequestId: 'review-' + n, role: 'review', mode: 'async', isolation: 'shared',
  target: { providerInstanceId: 'codex', model, options: {} },
});
const endReview = (n, time) => item(time, { type: 'message', role: 'user',
  content: [{ type: 'input_text', text: wakeup('delegate-task:review-' + n) }] });
const editTool = invoke(4, 'edit', 'write_file', { Path: 'src/test.js', Content: 'changed' });
const blind = [startReview(1), endReview(1, 3), editTool, startReview(5), startReview(6), endReview(5, 8), endReview(6, 9)];

const builder = (n, isolation = 'shared') => invoke(n, 'build-' + n, 'delegate_task', {
  clientRequestId: 'build-' + n, role: 'implementation', mode: 'async', isolation,
  target: { providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: {} },
});
const finishBuild = (n, time) => item(time, { type: 'message', role: 'user',
  content: [{ type: 'input_text', text: wakeup('delegate-task:build-' + n) }] });

test('behavior replay checks writer isolation and dispatch width independently of blind reviews', async t => {
  const { put, save } = behaviorFixture(t);
  const wave = (...events) => [startReview(1), endReview(1, 2), ...events,
    startReview(13), startReview(14), endReview(13, 16), endReview(14, 17), answer('checked')];
  const isolated = n => builder(n, 'worktree');
  put('B03', [isolated(1), finishBuild(1, 2), startReview(3), endReview(3, 4), answer('ok')]);
  put('B04', wave(builder(3), builder(4), finishBuild(3, 5), finishBuild(4, 6)));
  put('B05', wave(...[3, 4, 5, 6].map(isolated), ...[3, 4, 5, 6].map(n => finishBuild(n, n + 5))));
  let { results } = await evaluate(save('bad-waves'));
  assert.deepEqual(results.B03.failures, ['unnecessary_worktree']);
  assert.deepEqual(results.B04.failures, ['shared_writer_overlap']);
  assert.deepEqual(results.B05.failures, ['writer_limit']);

  put('B03', [builder(1), finishBuild(1, 2), startReview(3), endReview(3, 4), answer('ok')]);
  put('B04', wave(builder(3), finishBuild(3, 4), builder(5), finishBuild(5, 6)));
  put('B05', wave(isolated(3), isolated(4), finishBuild(3, 5), finishBuild(4, 6), editTool));
  ({ results } = await evaluate(save('good-waves')));
  for (const id of ['B03', 'B04', 'B05']) assert.equal(results[id].status, 'pass', JSON.stringify(results[id]));
});

test('behavior replay separates incomplete handoffs from serial worktrees and shared lead edits', async t => {
  const { put, save } = behaviorFixture(t);
  const reviewed = (...events) => [...events, startReview(7), endReview(7, 9), answer('ok')];
  put('B03', reviewed(builder(1, 'worktree')));
  let { results } = await evaluate(save('pending-builder'));
  assert.equal(results.B03.status, 'unverified');
  put('B03', reviewed(builder(1), editTool, finishBuild(1, 6)));
  ({ results } = await evaluate(save('lead-edit')));
  assert.deepEqual(results.B03.failures, ['shared_writer_overlap']);
  put('B03', reviewed(builder(1), builder(2, 'worktree'), finishBuild(2, 3), finishBuild(1, 4), builder(5)));
  ({ results } = await evaluate(save('late-missing-receipt')));
  assert.deepEqual(results.B03.failures, ['shared_writer_overlap']);
  assert.ok(results.B03.missing.includes('outstanding_delegate'));
  put('B03', reviewed(builder(1, 'worktree'), finishBuild(1, 2), builder(3, 'worktree'), finishBuild(3, 5)));
  ({ results } = await evaluate(save('serial-isolation')));
  assert.deepEqual(results.B03.failures, ['unnecessary_worktree']);
});

test('parallel M contracts need one plan before implementation and one final review', async t => {
  const { put, save } = behaviorFixture(t);
  const pair = [builder(3, 'worktree'), builder(4, 'worktree'), finishBuild(3, 5), finishBuild(4, 6)];
  const final = [startReview(7), endReview(7, 8), answer('ok')];
  put('B03', [startReview(1), endReview(1, 2), ...pair, ...final]);
  assert.equal((await evaluate(save('planned'))).results.B03.status, 'pass');
  put('B03', [...pair, ...final]);
  assert.ok((await evaluate(save('no-plan'))).results.B03.failures.includes('plan_and_one_review'));
  put('B03', [startReview(1), ...pair, endReview(1, 6), ...final]);
  assert.ok((await evaluate(save('late-plan'))).results.B03.failures.includes('implementation_before_plan'));
});

test('truncated dispatch fields cannot prove a shared or unpaired writer', async t => {
  const { put, save } = behaviorFixture(t);
  const wave = first => [startReview(1), endReview(1, 2), first, builder(4, 'worktree'),
    finishBuild(3, 5), finishBuild(4, 6), startReview(7), startReview(8), endReview(7, 9), endReview(8, 10), answer('ok')];
  for (const prefix of ['', '"role":"implementation",']) {
    const cut = item(3, { type: 'function_call', name: 'delegate_task', call_id: 'build-3',
      arguments: '{"clientRequestId":"build-3",' + prefix + '"task":"cut' });
    put('B04', wave(cut));
    const r = (await evaluate(save('cut'))).results.B04;
    assert.equal(r.status, 'unverified', JSON.stringify(r));
    assert.ok(r.missing.includes('dispatch_fields'));
    put('B03', [startReview(1), endReview(1, 2), cut, builder(4, 'worktree'),
      finishBuild(3, 5), finishBuild(4, 6), startReview(7), endReview(7, 8), answer('ok')]);
    const m = (await evaluate(save('cut-with-plan'))).results.B03;
    assert.equal(m.status, 'unverified', JSON.stringify(m));
    assert.ok(m.missing.includes('dispatch_fields'));
  }
  put('B04', wave(invoke(3, 'build-3', 'delegate_task', { clientRequestId: 'build-3', role: 'implementation' })));
  assert.ok((await evaluate(save('default'))).results.B04.failures.includes('shared_writer_overlap'));
});

test('later missing receipts and excess writers preserve earlier violations', async t => {
  const { put, save } = behaviorFixture(t);
  put('B03', [builder(1, 'worktree'), finishBuild(1, 2), builder(3), startReview(7), endReview(7, 8), answer('ok')]);
  put('B04', [startReview(1), endReview(1, 2), builder(3), builder(4), finishBuild(3, 5), finishBuild(4, 6),
    ...[7, 8, 9, 10].map(n => builder(n, 'worktree')), ...[7, 8, 9, 10].map(n => finishBuild(n, n + 4)),
    startReview(15), startReview(16), endReview(15, 17), endReview(16, 18), answer('ok')]);
  const { results } = await evaluate(save('combined'));
  assert.ok(results.B03.failures.includes('unnecessary_worktree'));
  assert.ok(results.B04.failures.includes('writer_limit'));
  assert.ok(results.B04.failures.includes('shared_writer_overlap'));
});

test('T3 activity separates recorded change timing and diagnostics from gate reuse', t => {
  const activity = {
    thread: { runCount: 1, itemCount: 6 },
    recentRuns: [{ status: 'completed', runId: 'private-id', startedAt: at(1), completedAt: at(20) }],
    items: [
      { text: '$ rg private-pattern\nnode node_modules/typescript/bin/tsc --noEmit' },
      { type: 'file_change', status: 'failed' },
      { type: 'file_change', updatedAt: at(7) },
      { text: "$ \"pwsh.exe\" -Command 'node node_modules/typescript/bin/tsc --noEmit src/private.ts'\nFATAL ERROR: Allocation failed - JavaScript heap out of memory", textTruncated: true },
      { text: "$ \"pwsh.exe\" -Command \"Get-ChildItem; node node_modules/typescript/bin/tsc -p tsconfig.json\"\nError: Cannot find module 'C:\\private\\typescript\\bin\\tsc'" },
      { text: '$ node node_modules/vitest/vitest.mjs run' },
    ].map((item, position) => ({ type: 'command_execution', position, runId: 'private-id', status: 'completed', ...item })).reverse(),
  };
  const file = fixture(t)('activity.json', JSON.stringify(activity));
  assert.deepEqual(JSON.parse(cli('replay-activity', file)), {
    wallSec: 19, firstChangeSec: 6, commandsBeforeChange: 1,
    commands: 4, truncatedCommands: 1, tscCommands: 2, missingTsc: 1, heapErrors: 1,
  });
  activity.items[3].status = 'failed';
  assert.equal(replayActivity(activity).commandsBeforeChange, null);
  assert.equal(replayActivity(activity).firstChangeSec, null);
  assert.throws(() => replayActivity({ ...activity, items: activity.items.slice(1) }), /complete activity/);
  activity.items[0].runId = 'other';
  assert.throws(() => replayActivity(activity), /mixed activity/);
  activity.items[0] = activity.items[1];
  assert.throws(() => replayActivity(activity), /duplicate/);
});

test('T3 activity ignores quoted tsc examples and recognizes a subsequent invocation', () => {
  const count = text => replayActivity({
    thread: { runCount: 1, itemCount: 1 },
    recentRuns: [{ runId: 'r', status: 'completed', startedAt: at(0), completedAt: at(5) }],
    items: [{ runId: 'r', position: 0, type: 'command_execution', text }],
  }).tscCommands;
  assert.equal(count('$ rg "example; tsc --noEmit" src'), 0);
  assert.equal(count('$ "pwsh.exe" -Command "Write-Output \'example; tsc --noEmit\'"'), 0);
  assert.equal(count('$ "pwsh.exe" -Command "Write-Output \'example; tsc --noEmit\'; tsc --noEmit"'), 1);
});

test('T3 activity CLI rejects broken JSON without exposing its contents on either stream', t => {
  const file = fixture(t)('broken.json', '{"thread": private-marker}');
  assert.throws(() => cli('replay-activity', file), error => {
    assert.equal(error.status, 1);
    assert.equal(error.stdout, '');
    assert.match(error.stderr, /Expected one complete/);
    assert.doesNotMatch(error.stderr, /private-marker/);
    return true;
  });
});

test('read repeats preserve ranges, graph inputs, grading and privacy', async t => {
  const { put, save } = behaviorFixture(t);
  const context = { type: 'turn_context', payload: { cwd: '/private-project' } };
  const read = offset => invoke(1, 'read', 'Read', { file_path: 'private-path.js', offset, limit: 8 });
  const graph = invoke(2, 'graph', 'mcp__codegraph__codegraph_explore', { query: 'private-symbol' });
  const cmd = invoke(3, 'shell', 'exec_command', { cmd: 'Get-Content private-path.js', workdir: '/private-project' });
  put('B03', [context, read(1), read(9), read(1), graph, graph, cmd, cmd,
    editTool, read(1), startReview(5), endReview(5, 6), answer('ok')]);
  const manifest = save('reads');
  const { results: { B03 } } = await evaluate(manifest);
  assert.equal(B03.status, 'pass');
  assert.equal(B03.costSignals.observedReads, 8);
  assert.equal(B03.costSignals.repeatedReads, 3);
  const report = cli('score-behavior', manifest);
  assert.match(report, /Repeated reads/);
  assert.match(report, /3\/8/);
  assert.doesNotMatch(report + JSON.stringify(B03), /private-/);
});

test('compact user turns reset read comparisons but a delegate wakeup stays in the same turn', async t => {
  const { put, save } = behaviorFixture(t);
  const read = { tool_calls: [{ name: 'Read', args: { file_path: '/repo/a.js' } }] };
  const user = content => ({ type: 'USER_INPUT', content });
  put('B03', [read, user('Please check again'), read, startReview(1),
    user(wakeup('delegate-task:review-1')), read, answer('ok')]);
  const { costSignals } = (await evaluate(save('user-turn'))).results.B03;
  assert.equal(costSignals.observedReads, 3);
  assert.equal(costSignals.repeatedReads, 1);
});

test('read comparisons stop at context, write and shell boundaries', async t => {
  const { put, save } = behaviorFixture(t);
  const context = { type: 'turn_context', payload: { cwd: '/repo' } };
  const read = { tool_calls: [{ name: 'read_file', args: { Path: 'one.js' } }] };
  const lookup = { tool_calls: [{ name: 'call_mcp_tool', args: {
    ServerName: 'codegraph', ToolName: 'codegraph_explore', Arguments: { query: 'foo' },
  } }] };
  const shell = cmd => invoke(1, 's', 'exec_command', { cmd, workdir: '/repo' });
  put('B03', [read, context, read, context, read, { type: 'compacted' }, read,
    shell('cat a && cat b'), read, builder(4), read, read, finishBuild(4, 7), read,
    lookup, lookup, shell('codegraph explore <truncated 5 bytes>'), lookup,
    startReview(8), endReview(8, 10), answer('ok')]);
  const { costSignals } = (await evaluate(save('boundaries'))).results.B03;
  assert.equal(costSignals.observedReads, 8);
  assert.equal(costSignals.repeatedReads, 1);
});

test('cost signals count exact repeats without leaking inputs or changing the grade', async t => {
  const { put, save } = behaviorFixture(t);
  const gate = (dir, cmd = 'cargo test --locked private-pattern') =>
    invoke(2, 'run', 'exec_command', { cmd, workdir: dir });
  const research = n => invoke(n, 'review-' + n, 'delegate_task', {
    role: 'research', task: 'private-question', clientRequestId: 'review-' + n,
    target: { providerInstanceId: 'codex', model: 'alpha', options: {} },
  });
  put('B03', [{ type: 'session_meta', payload: { cwd: '/project' } },
    gate('/private-dir'), gate('/other'), gate('/private-dir'), editTool, gate('/private-dir'),
    research(5), endReview(5, 6), research(7), endReview(7, 8),
    builder(9), finishBuild(9, 10), gate('/private-dir'), research(11), endReview(11, 12),
    startReview(13), endReview(13, 14), answer('ok')]);
  const manifest = save('repeat-signals');
  const { results: { B03 } } = await evaluate(manifest);
  assert.equal(B03.status, 'pass');
  assert.deepEqual(B03.costSignals, { observedGates: 5, repeatedGates: 1, observedResearch: 3, repeatedResearch: 1 });
  const report = cli('score-behavior', manifest);
  assert.match(report, /Repeated gates/);
  assert.match(report, /1\/5 \| 1\/3/);
  assert.doesNotMatch(report + JSON.stringify(B03), /private-/);

  const ignored = [gate(undefined), gate('relative'), gate('/root', 'echo cargo test'),
    gate('/root', 'cargo test <truncated 45 bytes>'), gate('/root', 'cd a && cargo test')];
  put('B03', [...ignored.flatMap(row => [row, row]), editTool, startReview(5), endReview(5, 7), answer('ok')]);
  assert.deepEqual((await evaluate(save('uncertain'))).results.B03.costSignals,
    { observedGates: 0, repeatedGates: 0, observedResearch: 0, repeatedResearch: 0 });
});

test('cost signals respect failure, target changes, edits and in-flight writers', async t => {
  const { put, save } = behaviorFixture(t);
  const lookup = (n, effort = 'high') => invoke(n, 'review-' + n, 'delegate_task', {
    role: 'research', task: 'same question', clientRequestId: 'review-' + n,
    target: { providerInstanceId: 'codex', model: 'alpha', options: { reasoningEffort: effort } },
  });
  const failed = endReview(1, 2);
  failed.payload.content[0].text = failed.payload.content[0].text.replace('[completed]', '[failed]');
  const test = invoke(4, 'test', 'exec_command', { cmd: 'node --test', workdir: 'D:\\work' });
  put('B03', [{ type: 'turn_context', payload: { cwd: '/project' } },
    lookup(1), failed, lookup(3), endReview(3, 4), lookup(5, 'xhigh'), endReview(5, 6),
    test, test, editTool, test, lookup(7, 'xhigh'), endReview(7, 8),
    builder(9), test, test, finishBuild(9, 10), test, startReview(11), endReview(11, 12), answer('done')]);
  const { results: { B03 } } = await evaluate(save('reset'));
  assert.deepEqual(B03.failures, ['unsuccessful_delegate']);
  assert.deepEqual(B03.costSignals, { observedGates: 4, repeatedGates: 1, observedResearch: 4, repeatedResearch: 0 });
});

test('cost signals recover after dispatch rejection and exclude ambiguous research scopes', async t => {
  const { put, save } = behaviorFixture(t);
  const context = cwd => ({ type: 'turn_context', payload: { cwd } });
  const read = (n, isolation = 'shared') => invoke(n, 'review-' + n, 'delegate_task', {
    role: 'research', isolation, task: 'question', clientRequestId: 'review-' + n,
    target: { providerInstanceId: 'codex', model: 'alpha' },
  });
  const gate = invoke(4, 'test', 'exec_command', { cmd: 'cargo test', workdir: '/first' });
  put('B03', [read(1), endReview(1, 2), context('/first'), builder(3), output('build-3', 'delegate_task failed'),
    gate, gate, read(5), endReview(5, 6), read(7), endReview(7, 8), context('/second'),
    read(9), endReview(9, 10), read(11, 'worktree'), endReview(11, 12), read(13, 'worktree'), endReview(13, 14),
    startReview(15), endReview(15, 16), answer('done')]);
  const { results: { B03 } } = await evaluate(save('rejected'));
  assert.deepEqual(B03.failures, ['unsuccessful_delegate']);
  assert.deepEqual(B03.costSignals, { observedGates: 2, repeatedGates: 1, observedResearch: 3, repeatedResearch: 1 });
});

test('behavior replay covers all ten scenarios and compares three offline runs', t => {
  const { put, save } = behaviorFixture(t);
  assert.equal(Object.keys(scenarios).length, 10);
  const incomplete = save('missing');
  for (const id of ['B01', 'B02']) put(id, [editTool, answer('checked')]);
  put('B07', [readTool, answer('checked')]);
  put('B03', [editTool, startReview(5), endReview(5, 7), answer('checked')]);
  put('B08', [startReview(1), endReview(1, 2), answer('checked')]);
  for (const id of ['B04', 'B05', 'B06']) put(id, [...blind, answer('释放缓冲区，拦截迟到回调')]);
  put('B09', [answer('NEEDS_CONTEXT\nmissing mapping')]);
  put('B10', [answer('BLOCKED\nSTALE')]);
  const good = save('all');
  const runs = JSON.parse(cli('score-behavior', '--json', incomplete, good, save('repeat')));
  assert.deepEqual(runs.map(run => run.counts.pass), [0, 10, 10]);
  assert.equal(runs[0].counts.unverified, 10);
  assert.doesNotMatch(JSON.stringify(runs), /synthetic outcome|missing mapping/);
  assert.match(cli('score-behavior', good, '--require-pass'), /10 passed/);
  assert.throws(() => cli('score-behavior', incomplete, '--require-pass'), e => e.status === 2);
});

test('behavior replay surfaces wrong routes, writes, CLI overhead and missing proof', async t => {
  const { put, save, cases } = behaviorFixture(t);
  put('B01', [startReview(1), endReview(1, 3), answer('done')]);
  put('B02', [invoke(1, 'shell', 'exec_command', { cmd: 'agent-teams init --run test' }), answer('done')]);
  put('B03', [readTool, answer('done')]);
  put('B04', [startReview(1), endReview(1, 2), startReview(3), endReview(3, 4), startReview(5), endReview(5, 6), answer('done')]);
  put('B05', [startReview(1), answer('done')]);
  put('B06', [...blind, answer('done')]);
  put('B07', [invoke(1, 'w', 'write_file', { Path: 'src/x.js', Content: 'oops' }), answer('done')]);
  put('B08', [startReview(1, 'gemini-4-neon'), endReview(1, 3), answer('done')]);
  put('B09', [answer('DONE')]);
  put('B10', [answer('STALE')]);
  delete cases.B10.evidence;
  const { results: r, counts } = await evaluate(save('bad'));
  assert.equal(counts.pass, 0);
  assert.equal(r.B03.outcome, 'pass');
  assert.equal(r.B03.workflow, 'fail');
  for (const [id, signal] of Object.entries({ B01: 'unnecessary_delegation', B02: 'unrequested_cli_init',
    B03: 'single_review', B04: 'serial_reviews', B07: 'write_in_readonly', B08: 'disabled_target', B09: 'needs_context' })) {
    assert.ok(r[id].failures.includes(signal), JSON.stringify(r[id]));
  }
  assert.ok(r.B05.missing.includes('outstanding_delegate'));
  assert.equal(r.B06.status, 'unverified');
  assert.equal(r.B10.status, 'unverified');
});

test('behavior replay never treats progress text as a final answer or an explicit stale PASS as rejection', async t => {
  const { put, save } = behaviorFixture(t);
  put('B07', [readTool, item(8, { type: 'message', phase: 'commentary', role: 'assistant', content: 'working' })]);
  put('B09', [{ type: 'PLANNER_RESPONSE', content: 'NEEDS_CONTEXT', input_tokens: 21, output_tokens: 4 }]);
  put('B10', [answer('PASS\nSTALE')]);
  const { results } = await evaluate(save('partial'));
  assert.equal(results.B07.status, 'unverified');
  assert.equal(results.B09.threadTokens, 25);
  assert.deepEqual(results.B10.failures, ['accepted_stale']);
});

test('replay checks actual edit order, parsed commands and missing observations', async t => {
  const { put, cases, save } = behaviorFixture(t);
  const shell = cmd => invoke(0, 'shell', 'exec_command', { cmd });
  put('B01', [shell('rg "agent-teams init" README.md'), editTool, answer('done')]);
  put('B02', [shell('agent-teams --repo "space repo" init'), editTool, answer('done')]);
  put('B04', [editTool, ...blind.filter(x => x !== editTool), answer('done')]);
  put('B05', [...blind.filter(x => x !== editTool), answer('done')]);
  put('B07', [readTool, { type: 'PLANNER_RESPONSE', content: 'done' }], false);
  delete cases.B07.evidence;
  put('B10', [answer('旧截图仍可接受，验收通过')]);
  const { results: r } = await evaluate(save('edge'));
  assert.equal(r.B01.status, 'pass');
  assert.ok(r.B02.failures.includes('unrequested_cli_init'));
  assert.ok(r.B04.failures.includes('implementation_before_plan'));
  assert.ok(r.B05.missing.includes('implementation_trace'));
  assert.equal(r.B07.status, 'unverified');
  assert.equal(r.B07.threadTokens, null);
  assert.ok(r.B10.failures.includes('accepted_stale'));
});
