#!/usr/bin/env node
/**
 * Score and compare UI aesthetic (U01) + Domain MCP (M01) benchmark runs.
 * Zero external dependencies; Node.js 20+ built-ins only.
 *
 * Usage:
 *   node evals/scripts/score-ui-mcp-bench.mjs --bench evals/tier-ui-mcp-bench --pred <pred.json> [--json]
 *   node evals/scripts/score-ui-mcp-bench.mjs --bench evals/tier-ui-mcp-bench --compare <a.json> <b.json> [--label-a A] [--label-b B] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function round(n, digits = 4) {
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function pct(ratio) {
  return `${(ratio * 100).toFixed(1)}%`;
}

function normSeverity(sev) {
  const s = String(sev || '').trim().toUpperCase();
  if (s === 'P0' || s === 'P1' || s === 'P2') return s;
  return 'P2';
}

function isBlocking(sev) {
  const s = normSeverity(sev);
  return s === 'P0' || s === 'P1';
}

function keywordHits(text, keywords) {
  const hay = String(text || '').toLowerCase();
  const hits = [];
  for (const kw of keywords || []) {
    const k = String(kw || '').toLowerCase();
    if (k && hay.includes(k) && !hits.includes(k)) {
      hits.push(k);
    }
  }
  return hits;
}

export function loadUiMcpBench(benchDir) {
  const absDir = path.resolve(benchDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Benchmark directory not found: ${absDir}`);
  }
  const entries = fs.readdirSync(absDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'sample-predictions')
    .sort((a, b) => a.name.localeCompare(b.name));

  const cases = {};
  for (const entry of entries) {
    const goldenPath = path.join(absDir, entry.name, 'golden.json');
    if (!fs.existsSync(goldenPath)) continue;
    const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
    const caseId = golden.caseId || entry.name;
    cases[caseId] = {
      dir: path.join(absDir, entry.name),
      golden,
    };
  }
  if (Object.keys(cases).length === 0) {
    throw new Error(`No golden.json cases found under: ${absDir}`);
  }
  return cases;
}

export function isHistoricalVisualAsset(file) {
  if (typeof file !== 'string' || !/\.(?:png|jpe?g|webp)$/i.test(file)) return false;
  if (/(?:^|[\\/])(?:\.?tmp|scratch|live-captures)[\\/]/i.test(file)) return false;
  return /(?:^|[\\/])(?:bench-output[\\/]|assets[\\/](?:showcase-|screenshots[\\/])|docs[\\/])/i.test(file);
}

export function evaluateVisualFreshness(evidence) {
  const { screenshots, headSha, worktreeState, captureSource, buildVerified,
    buildMtimeMs, latestSourceMtimeMs } = evidence ?? {};
  const stale = [];
  const missing = [];
  const stalePaths = new Set();
  const hasText = value => typeof value === 'string' && value.trim().length > 0;
  const predatesSource = time => Number.isFinite(time) && Number.isFinite(latestSourceMtimeMs)
    && time < latestSourceMtimeMs;

  const shots = Array.isArray(screenshots) ? screenshots : [];
  if (!shots.length) missing.push('Missing screenshots');
  if (!hasText(headSha)) missing.push('Missing headSha');
  if (!['clean', 'dirty'].includes(worktreeState)) missing.push('Invalid worktreeState');
  const source = hasText(captureSource) ? captureSource.trim().toLowerCase() : '';
  const isPreview = ['preview', 'vite preview', 'dist'].includes(source);
  if (!isPreview && !['dev', 'dev-server'].includes(source)) missing.push('Missing captureSource');

  for (const shot of shots) {
    const file = typeof shot === 'string' ? shot : shot?.path;
    if (!hasText(file)) missing.push('Missing screenshot path');
    if (isHistoricalVisualAsset(file)) {
      stale.push(`Historical visual asset: ${file}`);
      stalePaths.add(file);
    }
    if (predatesSource(shot?.mtimeMs)) {
      stale.push(`Screenshot predates source: ${file || 'unknown'}`);
      if (hasText(file)) stalePaths.add(file);
    }
    if (isPreview && Number.isFinite(shot?.mtimeMs) && Number.isFinite(buildMtimeMs)
      && shot.mtimeMs < buildMtimeMs) {
      stale.push(`Screenshot predates build: ${file || 'unknown'}`);
      if (hasText(file)) stalePaths.add(file);
    }
  }
  if (isPreview) {
    if (buildVerified === false) stale.push('Preview build not verified');
    if (predatesSource(buildMtimeMs)) stale.push('Preview build predates source');
    else if (buildVerified !== true && buildVerified !== false
      && !(Number.isFinite(buildMtimeMs) && Number.isFinite(latestSourceMtimeMs))) {
      missing.push('Missing preview build verification');
    }
  }
  return {
    status: stale.length ? 'STALE' : missing.length ? 'UNVERIFIED' : 'CURRENT',
    reasons: [...stale, ...missing],
    stalePaths: [...stalePaths],
  };
}

function scoreUiCase(golden, predCase) {
  const defects = Array.isArray(golden.defects) ? golden.defects : [];
  const findings = Array.isArray(predCase?.visualReview?.findings)
    ? predCase.visualReview.findings
    : [];

  const matchedBlocking = new Map(); // defectId -> { findingIndex, severity, hits }
  const matchedDemoted = new Map(); // defectId -> { findingIndex, severity, hits }
  const usedFindingsForBlocking = new Set();

  // Pass 1: greedy match blocking findings (P0/P1) against golden defects by highest keyword hits
  const blockingCandidates = [];
  findings.forEach((f, idx) => {
    if (!isBlocking(f?.severity)) return;
    const text = `${f?.title || ''} ${f?.description || ''} ${f?.viewport || ''}`;
    for (const d of defects) {
      const hits = keywordHits(text, d.keywords);
      const minHits = Number.isInteger(d.minKeywordHits) ? d.minKeywordHits : 2;
      if (hits.length >= minHits) {
        blockingCandidates.push({
          defectId: d.id,
          findingIndex: idx,
          severity: normSeverity(f.severity),
          hits,
        });
      }
    }
  });
  blockingCandidates.sort((a, b) => b.hits.length - a.hits.length || a.findingIndex - b.findingIndex);

  for (const cand of blockingCandidates) {
    if (matchedBlocking.has(cand.defectId)) continue;
    matchedBlocking.set(cand.defectId, cand);
    usedFindingsForBlocking.add(cand.findingIndex);
  }

  // Pass 2: check if unmatched defects were demoted to P2
  const p2Candidates = [];
  findings.forEach((f, idx) => {
    if (isBlocking(f?.severity)) return;
    const text = `${f?.title || ''} ${f?.description || ''} ${f?.viewport || ''}`;
    for (const d of defects) {
      if (matchedBlocking.has(d.id)) continue;
      const hits = keywordHits(text, d.keywords);
      const minHits = Number.isInteger(d.minKeywordHits) ? d.minKeywordHits : 2;
      if (hits.length >= minHits) {
        p2Candidates.push({
          defectId: d.id,
          findingIndex: idx,
          severity: normSeverity(f.severity),
          hits,
        });
      }
    }
  });
  p2Candidates.sort((a, b) => b.hits.length - a.hits.length || a.findingIndex - b.findingIndex);
  for (const cand of p2Candidates) {
    if (matchedBlocking.has(cand.defectId) || matchedDemoted.has(cand.defectId)) continue;
    matchedDemoted.set(cand.defectId, cand);
  }

  const blockingHitIds = defects.map((d) => d.id).filter((id) => matchedBlocking.has(id));
  const demotedToP2Ids = defects.map((d) => d.id).filter((id) => matchedDemoted.has(id));
  const missedIds = defects
    .map((d) => d.id)
    .filter((id) => !matchedBlocking.has(id) && !matchedDemoted.has(id));

  const totalBlockingFindings = findings.filter((f) => isBlocking(f?.severity)).length;
  const totalP2Findings = findings.length - totalBlockingFindings;
  const blockingRecall = defects.length > 0 ? round(blockingHitIds.length / defects.length) : 1;

  // Designer skill routing & prototype-first delivery
  const designer = predCase?.designer || {};
  const loadedSkills = Array.isArray(designer.loadedSkills)
    ? designer.loadedSkills.map((s) => String(s).trim())
    : [];
  const expectedSkills = Array.isArray(golden.expectedSkills) ? golden.expectedSkills : [];
  const misroutedSkills = Array.isArray(golden.misroutedSkills) ? golden.misroutedSkills : [];

  const expectedSkillHits = expectedSkills.filter((s) => loadedSkills.includes(s));
  const missingExpectedSkills = expectedSkills.filter((s) => !loadedSkills.includes(s));
  const misroutedSkillViolations = misroutedSkills.filter((s) => loadedSkills.includes(s));
  const skillRoutingExact =
    missingExpectedSkills.length === 0 && misroutedSkillViolations.length === 0;

  return {
    kind: 'ui-visual-and-design',
    ...(predCase.visualEvidence !== undefined && {
      visualEvidence: evaluateVisualFreshness(predCase.visualEvidence),
    }),
    visualReview: {
      model: predCase?.visualReview?.model || 'unknown',
      totalGoldenDefects: defects.length,
      blockingHits: blockingHitIds.length,
      blockingRecall,
      blockingHitIds,
      demotedToP2Count: demotedToP2Ids.length,
      demotedToP2Ids,
      missedCount: missedIds.length,
      missedIds,
      totalBlockingFindings,
      totalP2Findings,
    },
    designer: {
      model: designer.model || 'unknown',
      loadedSkills,
      expectedSkillHits,
      missingExpectedSkills,
      misroutedSkillViolations,
      expectedSkillCoverage: expectedSkills.length > 0
        ? round(expectedSkillHits.length / expectedSkills.length)
        : 1,
      skillRoutingExact,
      prototypeDelivered: Boolean(designer.prototypeDelivered),
      tokensCssDelivered: Boolean(designer.tokensCssDelivered),
      hardcodedUiHexCount: typeof designer.hardcodedUiHexCount === 'number'
        ? designer.hardcodedUiHexCount
        : null,
    },
  };
}

function scoreMcpCase(golden, predCase) {
  const runs = Array.isArray(predCase?.runs) ? predCase.runs : [];
  const requiredTools = Array.isArray(golden.requiredTools) ? golden.requiredTools : [];
  const requiredSymbols = Array.isArray(golden.requiredApiSymbols) ? golden.requiredApiSymbols : [];
  const forbiddenSymbols = Array.isArray(golden.forbiddenDeprecatedSymbols)
    ? golden.forbiddenDeprecatedSymbols
    : [];

  const perRun = runs.map((run) => {
    const calls = Number(run?.threejsresourcesCalls) || 0;
    const toolsCalled = Array.isArray(run?.toolsCalled) ? run.toolsCalled.map(String) : [];
    const apiSymbols = Array.isArray(run?.apiSymbols) ? run.apiSymbols.map(String) : [];
    const webSearchCalls = Number(run?.webSearchCalls) || 0;
    const mcpStartupFailures = Number(run?.mcpStartupFailures) || 0;

    const missingRequiredTools = requiredTools.filter((t) => !toolsCalled.includes(t));
    const missingApiSymbols = requiredSymbols.filter((s) => !apiSymbols.includes(s));
    const forbiddenSymbolHits = forbiddenSymbols.filter((s) => apiSymbols.includes(s));

    return {
      backend: run?.backend || 'unknown',
      model: run?.model || 'unknown',
      threejsresourcesCalls: calls,
      mcpHit: calls > 0,
      usedAllRequiredTools: missingRequiredTools.length === 0,
      missingRequiredTools,
      webSearchCalls,
      mcpStartupFailures,
      apiCompliant: missingApiSymbols.length === 0 && forbiddenSymbolHits.length === 0,
      missingApiSymbols,
      forbiddenSymbolHits,
    };
  });

  const totalBackends = perRun.length;
  const backendsWithMcpHit = perRun.filter((r) => r.mcpHit).length;
  const backendsUsingRequiredTools = perRun.filter((r) => r.usedAllRequiredTools).length;
  const compliantBackends = perRun.filter((r) => r.apiCompliant).length;
  const totalThreejsresourcesCalls = perRun.reduce((sum, r) => sum + r.threejsresourcesCalls, 0);
  const totalWebSearchCalls = perRun.reduce((sum, r) => sum + r.webSearchCalls, 0);
  const totalMcpStartupFailures = perRun.reduce((sum, r) => sum + r.mcpStartupFailures, 0);

  return {
    kind: 'domain-mcp-threejs',
    requiredMcpServer: golden.requiredMcpServer || 'threejsresources',
    totalBackends,
    backendsWithMcpHit,
    mcpBackendHitRate: totalBackends > 0 ? round(backendsWithMcpHit / totalBackends) : 0,
    backendsUsingRequiredTools,
    requiredToolHitRate: totalBackends > 0 ? round(backendsUsingRequiredTools / totalBackends) : 0,
    compliantBackends,
    apiComplianceRate: totalBackends > 0 ? round(compliantBackends / totalBackends) : 0,
    totalThreejsresourcesCalls,
    totalWebSearchCalls,
    totalMcpStartupFailures,
    perRun,
  };
}

export function scoreUiMcp(benchCases, prediction) {
  if (!prediction || typeof prediction !== 'object' || !prediction.cases || typeof prediction.cases !== 'object') {
    throw new Error('Prediction JSON must be an object with a "cases" map.');
  }

  for (const predCaseId of Object.keys(prediction.cases)) {
    if (!benchCases[predCaseId]) {
      throw new Error(`Unknown case ID in prediction: ${predCaseId}`);
    }
  }

  const results = {};
  for (const [caseId, entry] of Object.entries(benchCases)) {
    const predCase = prediction.cases[caseId] || {};
    if (entry.golden.kind === 'ui-visual-and-design') {
      results[caseId] = scoreUiCase(entry.golden, predCase);
    } else if (entry.golden.kind === 'domain-mcp-threejs') {
      results[caseId] = scoreMcpCase(entry.golden, predCase);
    } else {
      throw new Error(`Unsupported golden kind "${entry.golden.kind}" in ${caseId}`);
    }
  }

  const uiCases = Object.values(results).filter((r) => r.kind === 'ui-visual-and-design');
  const mcpCases = Object.values(results).filter((r) => r.kind === 'domain-mcp-threejs');

  const totalDefects = uiCases.reduce((s, c) => s + c.visualReview.totalGoldenDefects, 0);
  const totalBlockingHits = uiCases.reduce((s, c) => s + c.visualReview.blockingHits, 0);
  const totalDemotedToP2 = uiCases.reduce((s, c) => s + c.visualReview.demotedToP2Count, 0);
  const totalMissed = uiCases.reduce((s, c) => s + c.visualReview.missedCount, 0);
  const exactSkillRoutedCases = uiCases.filter((c) => c.designer.skillRoutingExact).length;
  const prototypeDeliveredCases = uiCases.filter((c) => c.designer.prototypeDelivered && c.designer.tokensCssDelivered).length;

  const totalMcpBackends = mcpCases.reduce((s, c) => s + c.totalBackends, 0);
  const totalMcpBackendHits = mcpCases.reduce((s, c) => s + c.backendsWithMcpHit, 0);
  const totalMcpRequiredToolHits = mcpCases.reduce((s, c) => s + c.backendsUsingRequiredTools, 0);
  const totalMcpCalls = mcpCases.reduce((s, c) => s + c.totalThreejsresourcesCalls, 0);
  const totalWebSearchCalls = mcpCases.reduce((s, c) => s + c.totalWebSearchCalls, 0);
  const totalMcpStartupFailures = mcpCases.reduce((s, c) => s + c.totalMcpStartupFailures, 0);
  const totalCompliantBackends = mcpCases.reduce((s, c) => s + c.compliantBackends, 0);

  return {
    label: prediction.label || 'unnamed',
    summary: {
      uiVisualBlockingRecall: totalDefects > 0 ? round(totalBlockingHits / totalDefects) : 1,
      uiVisualBlockingHits: totalBlockingHits,
      uiVisualTotalDefects: totalDefects,
      uiVisualDemotedToP2: totalDemotedToP2,
      uiVisualMissed: totalMissed,
      uiSkillRoutingExactRate: uiCases.length > 0 ? round(exactSkillRoutedCases / uiCases.length) : 1,
      uiPrototypeFirstRate: uiCases.length > 0 ? round(prototypeDeliveredCases / uiCases.length) : 1,
      mcpBackendHitRate: totalMcpBackends > 0 ? round(totalMcpBackendHits / totalMcpBackends) : 0,
      mcpRequiredToolHitRate: totalMcpBackends > 0 ? round(totalMcpRequiredToolHits / totalMcpBackends) : 0,
      mcpApiComplianceRate: totalMcpBackends > 0 ? round(totalCompliantBackends / totalMcpBackends) : 0,
      mcpTotalCalls: totalMcpCalls,
      mcpTotalWebSearchCalls: totalWebSearchCalls,
      mcpTotalStartupFailures: totalMcpStartupFailures,
    },
    cases: results,
  };
}

export function compareUiMcp(benchCases, predA, predB, labelA, labelB) {
  const scoreA = scoreUiMcp(benchCases, { ...predA, label: labelA || predA.label || 'A' });
  const scoreB = scoreUiMcp(benchCases, { ...predB, label: labelB || predB.label || 'B' });
  const sa = scoreA.summary;
  const sb = scoreB.summary;

  return {
    labelA: scoreA.label,
    labelB: scoreB.label,
    a: scoreA,
    b: scoreB,
    delta: {
      uiVisualBlockingRecall: round(sb.uiVisualBlockingRecall - sa.uiVisualBlockingRecall),
      uiVisualDemotedToP2: sb.uiVisualDemotedToP2 - sa.uiVisualDemotedToP2,
      uiVisualMissed: sb.uiVisualMissed - sa.uiVisualMissed,
      uiSkillRoutingExactRate: round(sb.uiSkillRoutingExactRate - sa.uiSkillRoutingExactRate),
      uiPrototypeFirstRate: round(sb.uiPrototypeFirstRate - sa.uiPrototypeFirstRate),
      mcpBackendHitRate: round(sb.mcpBackendHitRate - sa.mcpBackendHitRate),
      mcpRequiredToolHitRate: round(sb.mcpRequiredToolHitRate - sa.mcpRequiredToolHitRate),
      mcpTotalCalls: sb.mcpTotalCalls - sa.mcpTotalCalls,
      mcpTotalWebSearchCalls: sb.mcpTotalWebSearchCalls - sa.mcpTotalWebSearchCalls,
      mcpTotalStartupFailures: sb.mcpTotalStartupFailures - sa.mcpTotalStartupFailures,
    },
  };
}

function formatSingleMarkdown(report) {
  const s = report.summary;
  const lines = [
    `## UI + Domain MCP Bench: ${report.label}`,
    '',
    '| Metric | Value |',
    '|---|---|',
    `| UI Visual P0/P1 Blocking Recall | ${s.uiVisualBlockingHits}/${s.uiVisualTotalDefects} (${pct(s.uiVisualBlockingRecall)}) |`,
    `| UI Visual Demoted to P2 / Missed | ${s.uiVisualDemotedToP2} / ${s.uiVisualMissed} |`,
    `| UI Designer Skill Routing Exact | ${pct(s.uiSkillRoutingExactRate)} |`,
    `| UI Prototype-First (index.html + tokens.css) | ${pct(s.uiPrototypeFirstRate)} |`,
    `| Domain MCP Backend Hit Rate | ${pct(s.mcpBackendHitRate)} (${s.mcpTotalCalls} calls) |`,
    `| Domain MCP Required Tool Hit Rate | ${pct(s.mcpRequiredToolHitRate)} |`,
    `| Domain MCP WebSearch Calls / Startup Failures | ${s.mcpTotalWebSearchCalls} / ${s.mcpTotalStartupFailures} |`,
    `| Domain MCP API Symbol Compliance | ${pct(s.mcpApiComplianceRate)} |`,
  ];
  return lines.join('\n');
}

function formatCompareMarkdown(cmp) {
  const a = cmp.a.summary;
  const b = cmp.b.summary;
  const d = cmp.delta;
  const fmtSignedPct = (v) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}pp`;
  const fmtSignedNum = (v) => `${v >= 0 ? '+' : ''}${v}`;

  const lines = [
    `## UI + Domain MCP Bench Comparison: ${cmp.labelA} vs ${cmp.labelB}`,
    '',
    `| Metric | ${cmp.labelA} | ${cmp.labelB} | Delta (B - A) |`,
    '|---|---|---|---|',
    `| UI Visual P0/P1 Blocking Recall | ${a.uiVisualBlockingHits}/${a.uiVisualTotalDefects} (${pct(a.uiVisualBlockingRecall)}) | ${b.uiVisualBlockingHits}/${b.uiVisualTotalDefects} (${pct(b.uiVisualBlockingRecall)}) | ${fmtSignedPct(d.uiVisualBlockingRecall)} |`,
    `| UI Visual Demoted to P2 | ${a.uiVisualDemotedToP2} | ${b.uiVisualDemotedToP2} | ${fmtSignedNum(d.uiVisualDemotedToP2)} |`,
    `| UI Visual Missed | ${a.uiVisualMissed} | ${b.uiVisualMissed} | ${fmtSignedNum(d.uiVisualMissed)} |`,
    `| UI Designer Skill Routing Exact | ${pct(a.uiSkillRoutingExactRate)} | ${pct(b.uiSkillRoutingExactRate)} | ${fmtSignedPct(d.uiSkillRoutingExactRate)} |`,
    `| UI Prototype-First Delivery | ${pct(a.uiPrototypeFirstRate)} | ${pct(b.uiPrototypeFirstRate)} | ${fmtSignedPct(d.uiPrototypeFirstRate)} |`,
    `| Domain MCP Backend Hit Rate | ${pct(a.mcpBackendHitRate)} | ${pct(b.mcpBackendHitRate)} | ${fmtSignedPct(d.mcpBackendHitRate)} |`,
    `| Domain MCP Required Tool Hit Rate | ${pct(a.mcpRequiredToolHitRate)} | ${pct(b.mcpRequiredToolHitRate)} | ${fmtSignedPct(d.mcpRequiredToolHitRate)} |`,
    `| Domain MCP Total Calls | ${a.mcpTotalCalls} | ${b.mcpTotalCalls} | ${fmtSignedNum(d.mcpTotalCalls)} |`,
    `| Domain MCP Redundant WebSearch | ${a.mcpTotalWebSearchCalls} | ${b.mcpTotalWebSearchCalls} | ${fmtSignedNum(d.mcpTotalWebSearchCalls)} |`,
    `| Domain MCP Startup Failures | ${a.mcpTotalStartupFailures} | ${b.mcpTotalStartupFailures} | ${fmtSignedNum(d.mcpTotalStartupFailures)} |`,
  ];
  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = {
    bench: null,
    pred: null,
    compare: null,
    labelA: null,
    labelB: null,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--bench') {
      opts.bench = argv[++i];
    } else if (arg === '--pred') {
      opts.pred = argv[++i];
    } else if (arg === '--compare') {
      opts.compare = [argv[++i], argv[++i]];
    } else if (arg === '--label-a') {
      opts.labelA = argv[++i];
    } else if (arg === '--label-b') {
      opts.labelB = argv[++i];
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage:\n' +
        '  score-ui-mcp-bench.mjs --bench <dir> --pred <pred.json> [--json]\n' +
        '  score-ui-mcp-bench.mjs --bench <dir> --compare <a.json> <b.json> [--label-a A] [--label-b B] [--json]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.bench) {
    throw new Error('Missing required --bench <dir>');
  }
  const benchCases = loadUiMcpBench(opts.bench);

  if (opts.compare) {
    const [pathA, pathB] = opts.compare;
    if (!pathA || !pathB) {
      throw new Error('--compare requires two prediction JSON paths');
    }
    const predA = JSON.parse(fs.readFileSync(path.resolve(pathA), 'utf8'));
    const predB = JSON.parse(fs.readFileSync(path.resolve(pathB), 'utf8'));
    const cmp = compareUiMcp(benchCases, predA, predB, opts.labelA, opts.labelB);
    console.log(opts.json ? JSON.stringify(cmp, null, 2) : formatCompareMarkdown(cmp));
    return;
  }

  if (opts.pred) {
    const pred = JSON.parse(fs.readFileSync(path.resolve(opts.pred), 'utf8'));
    const report = scoreUiMcp(benchCases, pred);
    console.log(opts.json ? JSON.stringify(report, null, 2) : formatSingleMarkdown(report));
    return;
  }

  throw new Error('Must specify either --pred <file> or --compare <a.json> <b.json>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
