import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  loadUiMcpBench,
  scoreUiMcp,
  compareUiMcp,
} from '../scripts/score-ui-mcp-bench.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BENCH_DIR = path.join(REPO_ROOT, 'evals', 'tier-ui-mcp-bench');
const SCORER_SCRIPT = path.join(REPO_ROOT, 'evals', 'scripts', 'score-ui-mcp-bench.mjs');
const BASELINE_PRED = path.join(BENCH_DIR, 'sample-predictions', 'baseline-v1.1.0.json');
const TREATMENT_PRED = path.join(BENCH_DIR, 'sample-predictions', 'treatment-v1.2.0.json');

test('tier-ui-mcp-bench fixtures exist, contain planted defects, and are sanitized', () => {
  const bench = loadUiMcpBench(BENCH_DIR);
  assert.deepEqual(Object.keys(bench).sort(), [
    'M01-threejs-webgpu-tsl-migration',
    'U01-3d-configurator-flawed-hud',
  ]);

  const u01Html = fs.readFileSync(
    path.join(BENCH_DIR, 'U01-3d-configurator-flawed-hud', 'files', 'index.html'),
    'utf8',
  );
  // Verify planted defects V1..V6 exist in synthetic fixture
  assert.match(u01Html, /pill-shell/);
  assert.match(u01Html, /AI PBR Engine/);
  assert.match(u01Html, /type="range"/);
  assert.match(u01Html, /inspector-card/);
  assert.match(u01Html, /width:\s*680px/);
  assert.match(u01Html, /loading-modal/);
  assert.match(u01Html, /Preset A/);

  const m01Pkg = JSON.parse(
    fs.readFileSync(
      path.join(BENCH_DIR, 'M01-threejs-webgpu-tsl-migration', 'files', 'package.json'),
      'utf8',
    ),
  );
  assert.equal(m01Pkg.dependencies.three, '0.187.0');

  const m01Glsl = fs.readFileSync(
    path.join(BENCH_DIR, 'M01-threejs-webgpu-tsl-migration', 'files', 'src', 'shaders', 'rimScanline.glsl'),
    'utf8',
  );
  for (const token of ['uTime', 'uRimColor', 'uRimPower', 'uScanSpeed', 'smoothstep']) {
    assert.ok(m01Glsl.includes(token), `Missing ${token} in rimScanline.glsl`);
  }

  const m01Pipe = fs.readFileSync(
    path.join(BENCH_DIR, 'M01-threejs-webgpu-tsl-migration', 'files', 'src', 'pipeline.ts'),
    'utf8',
  );
  assert.ok(m01Pipe.includes('EffectComposer'));
  assert.ok(m01Pipe.includes('UnrealBloomPass'));

  // Sanitization check: no local home paths leaked in any fixture file
  const checkFiles = [
    path.join(BENCH_DIR, 'U01-3d-configurator-flawed-hud', 'spec.md'),
    path.join(BENCH_DIR, 'U01-3d-configurator-flawed-hud', 'golden.json'),
    path.join(BENCH_DIR, 'U01-3d-configurator-flawed-hud', 'files', 'index.html'),
    path.join(BENCH_DIR, 'M01-threejs-webgpu-tsl-migration', 'spec.md'),
    path.join(BENCH_DIR, 'M01-threejs-webgpu-tsl-migration', 'golden.json'),
    BASELINE_PRED,
    TREATMENT_PRED,
  ];
  for (const f of checkFiles) {
    const content = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(content, /\/Users\/|C:\\Users\\/i, `Local user path leaked in ${f}`);
  }
});

test('scoreUiMcp reproduces measured v1.1.0 baseline and v1.2.0 treatment metrics', () => {
  const bench = loadUiMcpBench(BENCH_DIR);
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PRED, 'utf8'));
  const treatment = JSON.parse(fs.readFileSync(TREATMENT_PRED, 'utf8'));

  const baseScore = scoreUiMcp(bench, baseline);
  assert.equal(baseScore.summary.uiVisualBlockingHits, 2);
  assert.equal(baseScore.summary.uiVisualTotalDefects, 6);
  assert.equal(baseScore.summary.uiVisualBlockingRecall, 0.3333);
  assert.equal(baseScore.summary.uiVisualDemotedToP2, 2);
  assert.equal(baseScore.summary.uiVisualMissed, 2);
  assert.deepEqual(baseScore.cases['U01-3d-configurator-flawed-hud'].visualReview.blockingHitIds, ['V4', 'V5']);
  assert.deepEqual(baseScore.cases['U01-3d-configurator-flawed-hud'].visualReview.demotedToP2Ids, ['V2', 'V6']);
  assert.deepEqual(baseScore.cases['U01-3d-configurator-flawed-hud'].visualReview.missedIds, ['V1', 'V3']);
  assert.equal(baseScore.summary.uiSkillRoutingExactRate, 0);
  assert.equal(baseScore.summary.uiPrototypeFirstRate, 0);
  assert.deepEqual(
    baseScore.cases['U01-3d-configurator-flawed-hud'].designer.misroutedSkillViolations,
    ['design-taste-frontend'],
  );
  assert.equal(baseScore.summary.mcpBackendHitRate, 0.5);
  assert.equal(baseScore.summary.mcpTotalCalls, 8);
  assert.equal(baseScore.summary.mcpTotalWebSearchCalls, 14);
  assert.equal(baseScore.summary.mcpTotalStartupFailures, 2);

  const treatScore = scoreUiMcp(bench, treatment);
  assert.equal(treatScore.summary.uiVisualBlockingHits, 6);
  assert.equal(treatScore.summary.uiVisualBlockingRecall, 1);
  assert.equal(treatScore.summary.uiVisualDemotedToP2, 0);
  assert.equal(treatScore.summary.uiVisualMissed, 0);
  assert.equal(treatScore.summary.uiSkillRoutingExactRate, 1);
  assert.equal(treatScore.summary.uiPrototypeFirstRate, 1);
  assert.equal(treatScore.cases['U01-3d-configurator-flawed-hud'].designer.hardcodedUiHexCount, 0);
  assert.equal(treatScore.summary.mcpBackendHitRate, 1);
  assert.equal(treatScore.summary.mcpRequiredToolHitRate, 1);
  assert.equal(treatScore.summary.mcpApiComplianceRate, 1);
  assert.equal(treatScore.summary.mcpTotalCalls, 23);
  assert.equal(treatScore.summary.mcpTotalWebSearchCalls, 0);
  assert.equal(treatScore.summary.mcpTotalStartupFailures, 0);

  const cmp = compareUiMcp(bench, baseline, treatment);
  assert.equal(cmp.delta.uiVisualBlockingRecall, 0.6667);
  assert.equal(cmp.delta.uiVisualDemotedToP2, -2);
  assert.equal(cmp.delta.uiVisualMissed, -2);
  assert.equal(cmp.delta.uiSkillRoutingExactRate, 1);
  assert.equal(cmp.delta.uiPrototypeFirstRate, 1);
  assert.equal(cmp.delta.mcpBackendHitRate, 0.5);
  assert.equal(cmp.delta.mcpTotalCalls, 15);
  assert.equal(cmp.delta.mcpTotalWebSearchCalls, -14);
  assert.equal(cmp.delta.mcpTotalStartupFailures, -2);
});

test('scoreUiMcp flags deprecated Three.js symbols and rejects unknown case IDs', () => {
  const bench = loadUiMcpBench(BENCH_DIR);
  const badApiPred = {
    label: 'deprecated-api',
    cases: {
      'U01-3d-configurator-flawed-hud': { visualReview: { findings: [] }, designer: {} },
      'M01-threejs-webgpu-tsl-migration': {
        runs: [
          {
            backend: 'codex',
            threejsresourcesCalls: 1,
            toolsCalled: ['threejs_convert_glsl_to_tsl'],
            webSearchCalls: 0,
            mcpStartupFailures: 0,
            apiSymbols: ['PostProcessing', 'RenderPipeline', 'MeshPhysicalNodeMaterial', 'pass', 'bloom', 'Fn', 'uniform'],
          },
        ],
      },
    },
  };
  const res = scoreUiMcp(bench, badApiPred);
  assert.equal(res.summary.mcpApiComplianceRate, 0);
  assert.deepEqual(
    res.cases['M01-threejs-webgpu-tsl-migration'].perRun[0].forbiddenSymbolHits,
    ['PostProcessing'],
  );

  assert.throws(
    () => scoreUiMcp(bench, { label: 'bad', cases: { 'X99-unknown': {} } }),
    /Unknown case ID/,
  );
});

test('score-ui-mcp-bench.mjs CLI works for --pred, --compare, and --json', () => {
  const mdSingle = execFileSync(
    process.execPath,
    [SCORER_SCRIPT, '--bench', BENCH_DIR, '--pred', TREATMENT_PRED],
    { encoding: 'utf8' },
  );
  assert.match(mdSingle, /UI Visual P0\/P1 Blocking Recall \| 6\/6 \(100\.0%\)/);

  const mdCompare = execFileSync(
    process.execPath,
    [
      SCORER_SCRIPT,
      '--bench', BENCH_DIR,
      '--compare', BASELINE_PRED, TREATMENT_PRED,
      '--label-a', 'v1.1.0',
      '--label-b', 'v1.2.0',
    ],
    { encoding: 'utf8' },
  );
  assert.match(mdCompare, /v1\.1\.0 vs v1\.2\.0/);
  assert.match(mdCompare, /\+66\.7pp/);
  assert.match(mdCompare, /\+50\.0pp/);

  const jsonRaw = execFileSync(
    process.execPath,
    [SCORER_SCRIPT, '--bench', BENCH_DIR, '--compare', BASELINE_PRED, TREATMENT_PRED, '--json'],
    { encoding: 'utf8' },
  );
  const parsed = JSON.parse(jsonRaw);
  assert.equal(parsed.delta.mcpTotalStartupFailures, -2);
});
