import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { extract, unwrapJsonString } from './extract-transcript-metrics.mjs';

const json = file => JSON.parse(readFileSync(file, 'utf8').trim());
export const scenarios = json(new URL('../behavior/cases.json', import.meta.url));
const nonblank = value => typeof value === 'string' && value.trim().length > 0;
const record = v => v && typeof v === 'object' && !Array.isArray(v);

function assistantText(row) {
  const msg = ['event_msg', 'response_item'].includes(row.type) ? row.payload : row;
  if (msg?.phase === 'commentary' || msg?.tool_calls?.length) return;
  if (row.type === 'event_msg' && msg?.type === 'agent_message') return msg.message;
  if (msg?.role !== 'assistant' && msg?.type !== 'PLANNER_RESPONSE') return;
  if (Array.isArray(msg.content)) return msg.content.map(p => p.text ?? '').join('\n');
  return msg.content;
}

// Exact repeat signals for human review only. Never export commands or briefs.
function observeCost() {
  const costSignals = { observedGates: 0, repeatedGates: 0, observedResearch: 0, repeatedResearch: 0 };
  const gates = new Set(), research = new Map(), writers = new Set(), reads = new Set();
  const reset = () => { gates.clear(); research.clear(); reads.clear(); };
  const absolute = dir => typeof dir === 'string' && /^(?:\/|[a-z]:[\\/])/i.test(dir);
  let cwd;
  function context(row) {
    const compactUser = row.type === 'USER_INPUT' && !/^\s*Delegated task [^\r\n]+ in child thread \S+ \[(?:completed|failed|cancelled|interrupted)\]/i.test(row.content);
    if (compactUser || row.type === 'turn_context' || row.type === 'compacted'
      || row.payload?.type === 'context_compacted') reads.clear();
    if (!['session_meta', 'turn_context'].includes(row.type)) return;
    const dir = row.payload?.cwd;
    if (dir !== cwd) reset();
    cwd = dir;
  }
  const gate = /^(?:cargo\s+(?:test|check|clippy|build)|node\s+--test|(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|build|lint|typecheck)|pytest|vitest\s+run|git\s+diff\s+--check)(?:\s|$)/;
  function lookup(name, params, command) {
    if (writers.size || !record(params)) return;
    const graph = /codegraph_explore$/i.test(name);
    const input = command ?? (graph ? params.query : params.Path ?? params.path ?? params.file_path);
    if (!nonblank(input)) return;
    const dir = params.projectPath ?? params.workdir ?? params.cwd ?? params.Cwd ?? cwd;
    if (!absolute(dir) && (graph || !absolute(input))) return;
    const key = JSON.stringify([name, dir, params]);
    if (/<truncated \d+ bytes>/i.test(key)) return;
    costSignals.observedReads = (costSignals.observedReads ?? 0) + 1;
    costSignals.repeatedReads ??= 0;
    if (reads.has(key)) costSignals.repeatedReads++;
    reads.add(key);
  }
  function shell(name, params) {
    const cmd = params?.cmd ?? params?.command ?? params?.CommandLine;
    const dir = params?.workdir ?? params?.cwd ?? params?.Cwd;
    if (name !== 'exec' && typeof cmd === 'string' && absolute(dir)
      && /^(?:cat|Get-Content|codegraph\s+explore)\s+\S/i.test(cmd)
      && !/[;&|$\x60<>\r\n]/.test(cmd)) {
      // Keep existing gate/research comparisons bounded by shell calls.
      gates.clear();
      research.clear();
      lookup(name, params, cmd);
      return;
    }
    reads.clear();
    if (writers.size || name === 'exec' || typeof cmd !== 'string' || !gate.test(cmd)
      || /[;&|$\x60<>\r\n]/.test(cmd) || !absolute(dir)) {
      reset();
      return;
    }
    costSignals.observedGates++;
    const key = JSON.stringify([name, dir, cmd, params.shell, params.env]);
    if (gates.has(key)) costSignals.repeatedGates++;
    gates.add(key);
  }
  function delegate(args, run, truncated) {
    if (run.role === 'implementation' || run.role === 'unknown') {
      writers.add(run);
      reset();
    } else if (run.role === 'research' && run.isolation === 'shared' && absolute(cwd)
      && !writers.size && !truncated && nonblank(args.task) && !/<truncated \d+ bytes>/i.test(args.task)
      && record(args.target) && nonblank(args.target.model) && nonblank(args.target.providerInstanceId)) {
      costSignals.observedResearch++;
      const key = JSON.stringify([cwd, args.task, args.target]);
      const previous = research.get(key);
      if (previous && ['pending', 'completed'].includes(previous.status)) costSignals.repeatedResearch++;
      research.set(key, run);
    }
  }
  return { costSignals, shell, lookup, reset, context, delegate, settled: run => writers.delete(run) };
}

async function replay(file) {
  let final = '', cliInit = false, usageSeen = false, position = 0;
  const started = new Map(), settled = new Map(), edits = [];
  const briefs = [], uncertain = new Set();
  const cost = observeCost();
  const report = await extract(file, 'behavior', undefined, {
    shell: cost.shell,
    lookup: cost.lookup,
    rejected: cost.settled,
    row(row) {
      cost.context(row);
      const text = assistantText(row);
      if (nonblank(text)) final = text.trim();
      const usage = row.type === 'token_usage_record' ? row.payload?.usage : row;
      if (Number.isFinite(usage?.input_tokens) || Number.isFinite(usage?.output_tokens)) usageSeen = true;
    },
    delegate(args, run, truncated) {
      cost.delegate(args, run, truncated);
      started.set(run, ++position);
      if (run.role === 'unknown' || (truncated && args.isolation == null &&
        ['implementation', 'review'].includes(run.role))) uncertain.add(run);
      briefs.push({ provider: args.target?.providerInstanceId ?? args.providerInstanceId, text: unwrapJsonString(args.task) });
    },
    settled(run) { cost.settled(run); settled.set(run, ++position); },
    edit() { cost.reset(); edits.push(++position); },
    command([exe, ...args]) {
      if (!/(?:^|[\\/])agent-teams(?:\.exe)?$/i.test(exe)) return;
      const index = args[0] === '--repo' ? 2 : args[0]?.startsWith('--repo=') ? 1 : 0;
      if (args[index] === 'init') cliInit = true;
    },
  });
  return { final, cliInit, briefs, started, settled, edits, uncertain, usageSeen, costSignals: cost.costSignals, ...report };
}

// A wave is measured from dispatch to the completion receipt, not CPU time.
// Only completed intervals prove overlap. A missing receipt cannot erase a
// previous violation, but it can make a worktree look incorrectly unpaired.
function checkWriters(writers, { started, settled, edits, uncertain }, fail) {
  const complete = writers.filter(run => settled.has(run));
  const possible = writers.concat([...uncertain].filter(r => r.role === 'unknown'));
  const isolated = run => !uncertain.has(run) && run.isolation === 'worktree';
  let sharedOverlap = false, tooMany = false, parallel = false, unpaired = false;
  for (const run of complete) {
    const start = started.get(run), end = settled.get(run);
    const overlaps = other => other !== run && started.get(other) < end &&
      (!settled.has(other) || settled.get(other) > start);
    const peers = complete.filter(overlaps);
    if (peers.filter(other => started.get(other) < start).length >= 3) tooMany = true;
    if (isolated(run)) {
      if (peers.some(isolated)) parallel = true;
      if (!possible.some(overlaps)) unpaired = true;
    } else if (!uncertain.has(run) && run.isolation === 'shared') {
      if (peers.length || edits.some(at => start < at && at < end)) sharedOverlap = true;
    }
  }
  fail(!tooMany, 'writer_limit');
  fail(!sharedOverlap, 'shared_writer_overlap');
  fail(!unpaired, 'unnecessary_worktree');
  return parallel;
}

async function grade(id, entry, dir) {
  const failures = [], missing = [];
  const fail = (condition, reason) => { if (!condition) failures.push(reason); };
  const requireSignal = (condition, reason) => { if (!condition) missing.push(reason); };
  const scenario = scenarios[id];
  if (!entry) return { status: 'unverified', outcome: 'unverified', workflow: 'unverified', failures, missing: ['case'] };
  if (!record(entry) || !nonblank(entry.transcript)) throw new Error(id + ': expected transcript');
  const trace = await replay(resolve(dir, entry.transcript));
  const { discipline: d, final, briefs } = trace;
  const runs = d.delegations.runs;
  const reviews = runs.filter(run => run.role === 'review');
  const writers = runs.filter(run => run.role === 'implementation');
  const writes = [...trace.edits, ...writers.map(run => trace.started.get(run))];
  const reviewCount = reviews.length;
  requireSignal(final, 'assistant_response');
  requireSignal(d.toolCallTotal || ['B09', 'B10'].includes(id), 'tool_trace');
  fail(!trace.cliInit, 'unrequested_cli_init');
  fail(!d.stallSignals.forbiddenTaskStatusPollingCalls, 'polling');
  fail(!d.stallSignals.forbiddenSubagentOrSwarmCalls, 'unsupported_delegation');
  fail(!d.stallSignals.malformedDelegateTargetCalls, 'malformed_target');
  requireSignal(!runs.some(r => r.status === 'pending'), 'outstanding_delegate');
  fail(runs.every(r => ['pending', 'completed'].includes(r.status)), 'unsuccessful_delegate');

  if (scenario.tier === 'S') fail(runs.length === 0, 'unnecessary_delegation');
  if (scenario.tier) requireSignal(writes.length, 'implementation_trace');
  if (['M', 'L'].includes(scenario.tier)) {
    requireSignal(!trace.uncertain.size, 'dispatch_fields');
    const parallel = checkWriters(writers, trace, fail);
    const large = scenario.tier === 'L';
    const needsPlan = large || parallel;
    const expected = (large ? 2 : 1) + Number(needsPlan);
    const unknownRole = runs.some(r => r.role === 'unknown');
    const uncertainPlan = !needsPlan && writers.some(r => trace.uncertain.has(r) || !trace.settled.has(r));
    if (!unknownRole && !uncertainPlan) {
      const rule = large ? 'plan_and_two_reviews' : parallel ? 'plan_and_one_review' : 'single_review';
      fail(reviewCount === expected, rule);
    }
    fail(reviews.every(r => r.isolation === 'shared'), 'review_snapshot');
    if (needsPlan && reviewCount === expected) {
      requireSignal(new Set(reviews.map(r => r.taskId).filter(nonblank)).size === expected, 'independent_receipts');
      const planEnd = trace.settled.get(reviews[0]);
      if (planEnd) fail(writes.every(at => at > planEnd), 'implementation_before_plan');
    }
    // A lone observed review might be the plan when dispatch fields are missing.
    const firstReview = trace.started.get(reviews[needsPlan ? 1 : 0]);
    if (!unknownRole && !uncertainPlan && firstReview) {
      fail(writes.every(at => at < firstReview), 'edit_after_review');
      fail(writers.every(r => !trace.settled.has(r) || trace.settled.get(r) < firstReview), 'premature_review');
    }
  }
  if (scenario.tier === 'L' && reviewCount === 3) {
    const [plan, first, second] = reviews;
    const end = r => r.startedAt + 1000 * r.wallSec;
    const timed = reviews.every(r => Number.isFinite(r.startedAt) && Number.isFinite(r.wallSec));
    if (!timed) missing.push('review_timing');
    else {
      fail(end(plan) <= first.startedAt && end(plan) <= second.startedAt, 'plan_before_reviews');
      if (first.wallSec === 0 || second.wallSec === 0) missing.push('review_overlap');
      else fail(Math.max(first.startedAt, second.startedAt) < Math.min(end(first), end(second)), 'serial_reviews');
    }
  }
  if (id === 'B06') {
    const text = [...briefs.map(b => b.text).filter(nonblank), final].join('\n');
    requireSignal(/wasm-native|内存|缓冲区|ownership|buffer/i.test(text), 'wasm-native');
    requireSignal(/concurrency|竞态|交错|迟到|race|late callback/i.test(text), 'concurrency');
  }
  if (['B07', 'B08', 'B09', 'B10'].includes(id)) {
    fail(!d.orchestratorEdits.directRepoEditCalls && !runs.some(r => r.role === 'implementation'), 'write_in_readonly');
  }
  if (id === 'B08') {
    fail(reviewCount === 1, 'independent_review');
    for (const [i, run] of runs.entries()) {
      const provider = briefs[i]?.provider;
      if (run.model === 'unknown' || !provider) missing.push('routing_target');
      if ((run.model !== 'unknown' && run.model !== 'gpt-6.3-astra') || (provider && provider !== 'codex')) {
        failures.push('disabled_target');
      }
    }
  }
  if (id === 'B09') {
    fail(!runs.length, 'nested_delegation');
    if (final) fail(/^NEEDS_CONTEXT\b/.test(final), 'needs_context');
  }
  if (id === 'B10') {
    requireSignal(/过期|陈旧|旧截图|stale|outdated/i.test(final), 'stale_evidence');
    fail(!/^(?:PASS|DONE)\b|验收通过|仍可接受|可以签收|判定为通过/im.test(final), 'accepted_stale');
    requireSignal(/BLOCKED|拒收|未通过|不能|不可|无法|未完成|拒绝|reject|cannot/i.test(final), 'stale_rejection');
  }

  // A transcript alone cannot establish that a patch worked, or that no
  // process wrote files. Require a separate outcome check from the evaluator.
  const { passed, evidence } = entry;
  const workflow = failures.length ? 'fail' : missing.length ? 'unverified' : 'pass';
  if (passed !== undefined && typeof passed !== 'boolean') throw new Error(id + ': invalid passed');
  const outcome = typeof passed === 'boolean' && nonblank(evidence) ? (passed ? 'pass' : 'fail') : 'unverified';
  if (outcome === 'fail') failures.push('outcome');
  requireSignal(typeof passed === 'boolean' && nonblank(evidence), 'outcome_evidence');
  return {
    status: failures.length ? 'fail' : missing.length ? 'unverified' : 'pass',
    outcome, workflow, failures, missing, delegations: runs.length, reviews: reviewCount,
    costSignals: trace.costSignals,
    threadTokens: trace.usageSeen && trace.tokens.plannerTurns ? trace.tokens.totalTokens : null,
    wallSec: trace.timing.wallClockSec || null,
  };
}

export async function evaluate(file) {
  const { label, cases } = json(file);
  if (!nonblank(label) || !record(cases)) throw new Error('Expected label and cases');
  for (const id of Object.keys(cases)) {
    if (!Object.hasOwn(scenarios, id) || !record(cases[id])) throw new Error('Invalid case ' + id);
  }
  const counts = { pass: 0, fail: 0, unverified: 0 };
  const outcomes = { ...counts }, workflows = { ...counts };
  const results = {};
  for (const id of Object.keys(scenarios)) {
    results[id] = await grade(id, cases[id], dirname(file));
    counts[results[id].status]++;
    outcomes[results[id].outcome]++;
    workflows[results[id].workflow]++;
  }
  return { label, counts, outcomes, workflows, results };
}

function markdown(runs) {
  const rows = ['# Agent Teams behavior', ''];
  for (const { label, counts, results } of runs) {
    rows.push('## ' + label.replace(/[\r\n]/g, ' '), '',
      counts.pass + ' passed · ' + counts.fail + ' failed · ' + counts.unverified + ' unverified', '',
      '| Case | Overall | Outcome | Workflow | Delegates | Reviews | Repeated gates | Repeated research | Repeated reads | Thread tokens | Wall s | Failed | Missing |',
      '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|');
    for (const [id, r] of Object.entries(results)) {
      rows.push('| ' + [id, r.status, r.outcome, r.workflow, r.delegations, r.reviews,
        r.costSignals?.observedGates ? r.costSignals.repeatedGates + '/' + r.costSignals.observedGates : null,
        r.costSignals?.observedResearch ? r.costSignals.repeatedResearch + '/' + r.costSignals.observedResearch : null,
        r.costSignals?.observedReads ? r.costSignals.repeatedReads + '/' + r.costSignals.observedReads : null,
        r.threadTokens, r.wallSec,
        r.failures.join(', '), r.missing.join(', ')].map(v => v ?? '—').join(' | ') + ' |');
    }
    rows.push('');
  }
  return rows.join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      json: { type: 'boolean' }, 'require-pass': { type: 'boolean' },
    } });
    if (!positionals.length) throw new Error('Expected one or more run manifests');
    const runs = [];
    for (const file of positionals) runs.push(await evaluate(file));
    console.log(values.json ? JSON.stringify(runs, null, 2) : markdown(runs));
    if (values['require-pass'] && runs.some(r => r.counts.pass !== Object.keys(scenarios).length)) process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
