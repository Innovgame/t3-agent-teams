import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  evaluateVisualFreshness,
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

test('visual freshness rejects historical paths and outdated screenshots or preview builds', () => {
  const current = {
    screenshots: [{ path: 'tmp/round-7/page.png', mtimeMs: 300 }],
    headSha: 'abc1234', worktreeState: 'clean', captureSource: 'preview',
    buildVerified: true, buildMtimeMs: 200, latestSourceMtimeMs: 100,
  };
  const check = changes => evaluateVisualFreshness({ ...current, ...changes });
  assert.deepEqual(check({}), { status: 'CURRENT', reasons: [], stalePaths: [] });
  for (const captureSource of ['dev', ' DEV-server ']) {
    assert.equal(check({ captureSource, worktreeState: 'dirty', buildVerified: false,
      buildMtimeMs: 400 }).status, 'CURRENT');
  }
  for (const path of ['tmp/round-7/docs/page.png', '.tmp/assets/screenshots/page.png',
    'app\\scratch\\docs\\page.jpg', 'live-captures/bench-output/page.webp', 'assets/icon.png']) {
    assert.equal(check({ screenshots: [path] }).status, 'CURRENT', path);
  }
  for (const path of ['bench-output/pc-1280-showroom.png', 'assets/showcase-desktop-dark.jpg',
    'assets/screenshots/desktop.png', 'app\\docs\\images\\view.JPEG', 'docs/page.webp']) {
    const result = check({ screenshots: [...current.screenshots, { path, mtimeMs: 300 }] });
    assert.equal(result.status, 'STALE', path);
    assert.deepEqual(result.stalePaths, [path]);
    assert.ok(result.reasons.length);
  }
  const early = { path: 'tmp/round-7/early.png', mtimeMs: 99 };
  const outdated = check({ screenshots: [early] });
  assert.equal(outdated.status, 'STALE');
  assert.deepEqual(outdated.stalePaths, [early.path]);
  assert.equal(check({ headSha: '', screenshots: ['docs/old.png'] }).status, 'STALE');
  for (const changes of [{ screenshots: undefined }, { screenshots: [] }, { screenshots: [{}] },
    { headSha: undefined }, { worktreeState: 'unknown' }, { captureSource: '' },
    { captureSource: '   ' }, { captureSource: 'unknown' }, { captureSource: 1 }]) {
    const result = check(changes);
    assert.equal(result.status, 'UNVERIFIED');
    assert.ok(result.reasons.length);
    assert.deepEqual(result.stalePaths, []);
  }
});

test('static previews require a verified or current build before the screenshot', () => {
  const shot = { path: 'tmp/round-7/page.png', mtimeMs: 200 };
  for (const captureSource of ['preview', 'dist', 'vite preview', ' Preview ']) {
    const check = changes => evaluateVisualFreshness({
      screenshots: [shot], headSha: 'abc1234', worktreeState: 'clean', captureSource,
      latestSourceMtimeMs: 100, ...changes,
    });
    for (const changes of [{}, { buildMtimeMs: 150, latestSourceMtimeMs: undefined },
      { buildVerified: 'true', buildMtimeMs: NaN }]) {
      assert.deepEqual(check(changes), {
        status: 'UNVERIFIED', reasons: ['Missing preview build verification'], stalePaths: [],
      }, captureSource);
    }
    assert.equal(check({ buildVerified: true }).status, 'CURRENT');
    assert.equal(check({ buildMtimeMs: 100 }).status, 'CURRENT');
    assert.equal(check({ buildMtimeMs: 200 }).status, 'CURRENT');
    assert.deepEqual(check({ buildVerified: false }), {
      status: 'STALE', reasons: ['Preview build not verified'], stalePaths: [],
    });
    assert.deepEqual(check({ buildVerified: true, buildMtimeMs: 99 }), {
      status: 'STALE', reasons: ['Preview build predates source'], stalePaths: [],
    });
    assert.deepEqual(check({ buildVerified: true, buildMtimeMs: 201 }), {
      status: 'STALE', reasons: [`Screenshot predates build: ${shot.path}`], stalePaths: [shot.path],
    });
  }
});

test('optional visual evidence adds only a case diagnostic to existing predictions', () => {
  const bench = loadUiMcpBench(BENCH_DIR);
  const id = 'U01-3d-configurator-flawed-hud';
  for (const file of [BASELINE_PRED, TREATMENT_PRED]) {
    const prediction = JSON.parse(fs.readFileSync(file, 'utf8'));
    const original = scoreUiMcp(bench, prediction);
    assert.ok(!Object.hasOwn(original.cases[id], 'visualEvidence'));
    prediction.cases[id].visualEvidence = { screenshots: ['bench-output/old.png'] };
    const scored = scoreUiMcp(bench, prediction);
    assert.equal(scored.cases[id].visualEvidence.status, 'STALE');
    assert.deepEqual(scored.cases[id].visualEvidence.stalePaths, ['bench-output/old.png']);
    delete scored.cases[id].visualEvidence;
    assert.deepEqual(scored, original);
  }
});

test('visual evidence gates cover research, current UI/3D evaluation and A2 within skill budget', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', file), 'utf8');
  const normalized = read('SKILL.md').replace(/\r\n/g, '\n');
  const lines = normalized.replace(/\n$/, '').split('\n');
  assert.ok(lines.length <= 120);
  assert.ok([...normalized].length <= 7500);

  const sections = normalized.split(/^## /m);
  const redLines = sections[1];
  assert.match(redLines, /^主会话铁律（红线）/);
  const rules = redLines.split('\n').filter(line => /^\d+\.\s/.test(line));
  assert.equal(rules.length, 6);
  assert.match(rules[0], /^1\. .*全局写边界.*S 由主会话直接实施.*M\/L.*`builder`/);
  assert.match(rules[1], /^2\. .*不委派就跳过.*首次委派前.*`orchestrator_capabilities`、`resolve-models`.*`ensure-codegraph`.*M\/L 审前冻结工作树跑 `--sync`/);
  assert.match(rules[1], /首次即审查时合并为一次.*禁写时仅只读检测.*同波同工作树和配置共用/);
  const templates = read('references/task-templates.md');
  assert.match(templates, /下一波重新解析模型.*工作树变化后重新冻结并同步/);
  assert.match(templates, /--save-review.*一次采集.*--receipt.*仍须填写.*门禁前后的独立快照/);
  assert.match(rules[2], /^3\. .*只用 T3.*新建 `delegate_task`.*禁用 `invoke_subagent`、`swarm`、`t3_thread_send`/);
  assert.match(rules[3], /^4\. .*异步派发.*禁止主动轮询 `task_status`/);
  assert.match(rules[4], /^5\. .*防 Context Rot.*~200K.*\/compact/);
  assert.match(rules[5], /^6\. .*实拍隔离.*禁用历史图.*当前工作树新构建或直连 dev server.*独立临时目录.*HEAD SHA.*工作树状态.*来源.*禁写回.*bench-output\/.*assets\//);

  const delivery = sections.find(section => section.startsWith('UI 定调与交付'));
  assert.match(delivery, /3D 覆盖全机位/);
  assert.match(delivery, /阶段 B.*实读对应版本新鲜实拍.*(?:不能|无法)读图、来源缺失或陈旧（`STALE`）立即拒收并报告未完成.*禁止源码推断/s);

  const research = read('references/task-templates.md').split('## 1. 只读调研')[1].split('## 2.')[0];
  assert.match(research, /可读范围：.*\r?\n明确排除：.*bench-output\/.*assets\/showcase-.*历史参考.*mtime.*提交基线/);
  assert.match(research, /历史截图.*旧 scorecard.*当前 HEAD.*STALE\/待证/);

  const playbook = read('references/ui-playbook.md');
  const gate = playbook.split('视觉证据新鲜度门禁')[1].split('严禁源码臆断')[0];
  for (const term of ['主会话评估', '调研对比', '阶段 B 验收', 'CURRENT / STALE',
    'git rev-parse --short HEAD', 'git status --short', 'vite preview', 'mtime', '最新 commit',
    '受影响源码', 'dev server', '当轮独立临时目录', 'Read', '构建/服务来源', '采集时间',
    '反合理化拦截表', 'bench-output/', 'assets/', 'git log', '独立核验', '构建时间戳']) {
    assert.ok(gate.includes(term), `Missing visual gate: ${term}`);
  }
  const interceptions = gate.split('反合理化拦截表')[1];
  assert.match(interceptions, /^\s*\|.*bench\/capture 脚本.*bench-output\/.*\|.*覆写到当轮独立临时目录.*严禁写回仓库产物目录.*\|/m);
  const review = playbook.split('### 模板 A2')[1].split('```markdown')[1].split('```')[0];
  assert.match(review, /画面来源与新鲜度.*HEAD SHA.*clean\/dirty.*dev server.*采集时间.*当轮独立临时目录/);
  assert.match(review, /缺少来源.*早于待审版本.*STALE.*拒收.*视觉审查未完成（画面证据陈旧或来源不明）/);
});

test('shared-first builders bound heavy builds and hand off each worktree for read-only review', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
  const skill = read('skills/agent-teams/SKILL.md');
  const tasks = read('skills/agent-teams/references/task-templates.md');
  const ui = read('skills/agent-teams/references/ui-playbook.md');
  const preset = read('presets/gemini-gpt-default.md').split('### Layer 0 Atomic Builder')[1];
  const example = JSON.parse(preset.split('```json')[1].split('```')[0]);
  assert.equal(example.isolation, 'shared');
  assert.match(skill, /默认 `shared` 串行.*单路或有依赖禁开 `worktree`/);
  const split = tasks.split('### 独立验收与并行收益')[1].split('## 2.')[0];
  assert.match(skill, /#独立验收与并行收益.*独立验证.*不改变审查级别/);
  assert.match(split, /多路 .*worktree.*切片契约.*一轮方案前审/);
  assert.match(split, /未提交改动.*唯一写入者.*串行联验/);
  assert.match(split, /耗时之和减去最长一路.*额外.*不重复扣除/);
  assert.match(split, /主会话.*组合验证.*交接后再写入/);
  for (const doc of [skill, tasks, ui, preset]) {
    assert.match(doc, /2–3 路.*并发.*(?:重建|冷编译).*内存.*`worktree`.*重构建.*最多 2 路/);
  }
  for (const brief of [tasks, ui.split('### 模板 B')[1]]) {
    assert.match(brief, /交接引用.*worktreePath.*branch.*commit SHA.*禁止 push.*shared.*保留工作树改动/);
  }
  assert.match(tasks, /取消完成后.*核对.*交付物.*shared.*禁止盲目叠加/);
  assert.match(tasks, /t3_thread_launch.*\/compact.*禁止硬编码.*worktree/);
  const audit = tasks.split('## Worktree 合回审计与安全确认回收 SOP')[1];
  assert.match(audit, /只读.*audit-worktrees\.ps1.*refs\/heads\/main.*audit-worktrees\.sh/);
  assert.match(audit, /physicalPath.*branch.*tipOid.*baseOid.*safe_merged_candidate.*严禁按.*git cherry.*--force.*git worktree prune/);
  assert.match(audit, /用户确认.*git worktree remove <path>.*失败即停.*默认保留分支/);
});

test('routine work keeps domain checks and tiered reviews without a Rust run', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', name), 'utf8');
  const skill = read('SKILL.md');
  const tasks = read('references/task-templates.md');
  assert.match(skill, /日常 S\/M\/L 均不依赖 Rust CLI/);
  assert.doesNotMatch(skill, /--runtime|--contract|agent-teams (init|checkpoint|verify|metrics|knowledge)/);
  assert.match(skill, /^\| \*\*S\*\*.*验证.*无需委派/m);
  assert.match(skill, /^\| \*\*M\*\*.*一位独立.*logic_reviewer.*核验 diff.*全 Astra.*单审/m);
  assert.match(skill, /^\| \*\*L\*\*.*logic_reviewer.*global_reviewer.*并行双盲审/m);
  assert.match(skill, /重跑相关验证.*普通修复无需登记额度/);
  assert.match(tasks, /已有契约继续履行.*不能.*跳过阻塞项/);
  assert.match(read('references/delivery.md'), /M 必须声明 logic.*同家族.*global/);
  const categories = read('references/insights.md').matchAll(/^\| ([a-z0-9-]+) \|/gm);
  const names = Array.from(categories, m => m[1]);
  assert.equal(names.length, 7);
  for (const name of names) assert.ok(skill.includes('`' + name + '`'), name);
});

test('handoffs work without a CLI and keep recovery hints separate from acceptance', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', file), 'utf8');
  const guide = read('references/checkpoints.md');
  const handoff = guide.split('## 交接与接手')[1].split('## 可选持久断点')[0];
  const brief = guide.split('## 恢复摘要')[1].split('## 恢复判定')[0];
  assert.match(read('SKILL.md'), /#交接与接手.*用户要求.*状态不明不重派/);
  assert.match(handoff, /无需.*运行 CLI/);
  assert.match(handoff, /HEAD.*不能证明内容未变/);
  assert.match(handoff, /状态不明.*禁止重复派发.*无依赖工作/);
  assert.match(handoff, /规格、快照和环境.*未验证/);
  assert.match(brief, /--brief.*只读.*不自动重派/);
  assert.match(brief, /spec_matches=false.*全部门禁.*不能证明可以签收.*check/);
  assert.match(brief, /原契约规格.*结清旧请求.*新规格另建 run/);
  assert.match(guide, /`reuse` \| 规格与交付快照匹配.*写入任务以实际输出为准/);
  assert.match(brief, /去掉 .*--brief.*完整记录/);
});

test('project knowledge stays opt-in, scoped to evidence and out of blind review', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', file), 'utf8');
  const notes = read('references/insights.md').split('## 按需共享项目知识')[1].split('## 按需比较')[0];
  assert.match(read('SKILL.md'), /已启用.*项目知识复用.*过期.*查源码.*审查者不读/);
  assert.match(notes, /recall --role orchestrator --id-prefix verify\..*--source /);
  assert.match(notes, /\$book = .*recall .*--id-prefix verify\.cli\.knowledge \| ConvertFrom-Json/);
  assert.match(notes, /全部来源.*本轮实际执行.*禁止直接执行笔记文本/);
  assert.match(notes, /stale.*只列 ID.*重新核实.*旧版.*不要求安装/);
  assert.match(notes, /盲审与方案批判均禁读/);
});

test('risk routing distinguishes harmless edits from changes to shared behavior', () => {
  const skill = fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams/SKILL.md'), 'utf8');
  const tier = level => skill.split('\n').find(line => line.startsWith('| **' + level + '** |'));
  assert.match(tier('S'), /配置注释.*跨包.*拼写/);
  assert.match(tier('M'), /局部行为.*回归/);
  for (const risk of ['公共 API', '协议', '鉴权', '并发', '全面审查']) {
    assert.ok(tier('L').includes(risk), risk);
  }
  assert.match(skill, /单文件.*并发.*L/);
  assert.match(skill, /配置.*生成器.*下游/);
});

test('briefs share a short handoff and independent review template', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', name), 'utf8');
  const skill = read('SKILL.md');
  const tasks = read('references/task-templates.md');
  const handoff = tasks.split('\n').find(line => line.startsWith('> 首行选 '));
  for (const status of ['DONE', 'DONE_WITH_CONCERNS', 'NEEDS_CONTEXT', 'BLOCKED']) {
    assert.ok(skill.includes('`' + status + '`'), status);
    assert.ok(handoff?.includes(status + '（'), status);
  }
  assert.doesNotMatch(tasks, /直接输出 PASS/);
  assert.match(tasks, /必需验证.*未通过.*BLOCKED/);
  assert.match(tasks, /不替代.*验收/);
  const reviews = tasks.split('## 4.')[1].split('## 7.')[0];
  assert.match(reviews, /\(#子任务短回报\).*共用文本.*本路焦点/);
  assert.equal(reviews.match(/10–15/g)?.length, 1);
  assert.match(reviews, /独立只读.*不派生/);
  assert.match(reviews, /logic_reviewer.*竞态/);
  assert.match(reviews, /global_reviewer.*调用方/);
  assert.match(reviews, /触发条件.*影响.*证据/);
  assert.match(reviews, /先独立.*再.*首审/);
});

test('builders get scoped regression steps and report evidence without priming reviewers', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', name), 'utf8');
  const implementation = read('references/task-templates.md').split('## 3. 原子实施')[1].split('## 4.')[0];
  const brief = implementation.split('```text')[1].split('```')[0];
  assert.match(read('SKILL.md'), /直接实施.*已采纳.*终审前逐项核对/);
  assert.match(implementation, /待证或驳回.*不转成新需求.*无前审.*不额外派审/);
  assert.match(implementation, /实际断言和执行结果.*不传前审结论或实施自评/);
  assert.match(brief, /目标与基线.*仓库规范.*外部契约.*禁止事项/);
  assert.match(brief, /验收.*触发步骤.*可观察结果.*验证方法.*已采纳/);
  assert.match(brief, /可修改文件.*只读路径.*直接调用方.*测试入口/);
  assert.match(brief, /隔离时.*目录联接.*符号链接.*允许用途/);
  assert.match(brief, /必需验证.*环境限制.*测试夹具.*BLOCKED/);
  assert.match(brief, /复用已有断言.*补回归.*先核实工具和配置/);
  assert.match(brief, /每项验收.*测试名.*证据.*结果.*必需项缺证据报 BLOCKED/);
  assert.match(brief, /前提冲突.*连续失败 2 次.*即停.*已尝试方案.*精确报错.*根因假设.*待决项/);
  assert.match(brief, /仅 worktree.*门禁通过后本地原子提交/);
});

test('handoff self-checks stay local and shared briefs preserve independent review', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', name), 'utf8');
  const skill = read('SKILL.md');
  const tasks = read('references/task-templates.md');
  const check = tasks.split('### 交付前自检')[1].split('### 测试环境')[0];
  const shared = tasks.split('### 共用审查材料')[1].split('## 5.')[0];
  assert.match(skill, /当前上下文.*#交付前自检/);
  assert.match(skill, /主会话可一次生成.*#共用审查材料/);
  assert.match(check, /不新增委派.*不为自检重复/);
  assert.match(check, /范围外.*保留他人改动/);
  assert.match(check, /失败后状态.*新增回归.*原问题.*未实测范围/);
  assert.match(check, /不替代独立审查/);
  assert.match(tasks.split('## 7.')[1], /自检实际范围.*原触发.*失败路径/);
  assert.match(shared, /简单任务沿用.*已冻结.*review-brief\.mjs/);
  assert.match(shared, /不传自评.*相同材料.*完整原始差异.*新增文件/);
});

test('fixture reuse keeps setup failures separate from regressions and integration evidence', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', name), 'utf8');
  const setup = read('references/task-templates.md').split('### 测试环境与夹具复用')[1].split('### 验证复用条件')[0];
  assert.match(read('SKILL.md'), /隔离环境.*#测试环境与夹具复用/);
  assert.match(setup, /环境已明确.*不增加准备步骤/);
  assert.match(setup, /每例新建.*失败也要恢复.*释放资源/);
  assert.match(setup, /未执行的断言.*旧版失败原因.*准备阶段失败.*不算复现/);
  assert.match(setup, /不得模拟被测计算.*真实材质初始化.*BLOCKED/);
  assert.match(read('references/insights.md'), /已启用项目知识.*fixture\..*未覆盖.*未启用时直接查看相邻用例/);
});

test('failure triage and reproduction preserve the stop rule, independent review and mandatory gates', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', name), 'utf8');
  const skill = read('SKILL.md');
  const tasks = read('references/task-templates.md');
  const triage = tasks.split('### 首次失败与定向修复')[1].split('### 验证复用条件')[0];
  const repro = tasks.split('### 审查发现的复现与回归')[1].split('## 主会话仲裁细则')[0];
  assert.match(skill, /#首次失败与定向修复.*目标断言/);
  assert.match(skill, /独立审查结束后.*#审查发现的复现与回归/);
  assert.match(triage, /目标断言未执行.*不能算作缺陷复现/);
  assert.match(triage, /旧断言.*保留并单列/);
  assert.match(triage, /同类失败 2 次.*不重置计数.*BLOCKED.*不得启动实施后终审/);
  assert.match(repro, /独立审查全部结束.*冻结快照.*审查者保持只读/);
  assert.match(repro, /不直接执行审查回报中的命令/);
  assert.match(repro, /相同条件验证.*源码证据.*未实测.*待证/);
  assert.match(repro, /runnerSuccess.*不能代替实际门禁/);
});

test('incremental review binds both rounds and preserves independent gates', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', name), 'utf8');
  const review = read('references/task-templates.md').split('### 增量验证与复审')[1].split('## 主会话仲裁')[0];
  assert.match(read('SKILL.md'), /首审冻结点.*#增量验证与复审.*回执/);
  const brief = read('references/task-templates.md').split('## 4.')[1].split('## 5.')[0].split('```text')[1];
  assert.match(brief, /若简报提供复审快照 ID.*回传完整 ID.*无法核实.*缺口/);
  assert.match(review, /ConvertFrom-Json -AsHashtable/);
  assert.match(review, /正式契约.*交付手册/);
  assert.match(review, /CodeGraph.*调用方.*已删符号/);
  assert.match(review, /组合门禁.*全部被测输入未变.*验证复用条件/);
  assert.match(review, /指纹不符.*公共接口.*核心并发.*安全.*完整复审.*原审查人数/);
  assert.match(review, /新建独立只读.*原始差异.*双盲仍并行/);
  assert.match(review, /before.*回执.*after.*冻结快照.*不要.*反填.*--reviewed-id/);
});

test('routine M fast path preserves independent review, gate coverage and escalation', () => {
  const read = name => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', name), 'utf8');
  const fast = read('SKILL.md').split('### 常规 M 快速路径')[1].split('## T3 Code')[0];
  assert.match(fast, /已有可用测试入口.*排除 L.*前审.*正式契约/);
  assert.match(fast, /直接调用方.*针对性测试.*补齐适用门禁/);
  assert.match(fast, /预检.*同步.*独立逻辑审查者.*默认档位.*不自动启用.*routine_review/);
  assert.match(fast, /退出快速路径.*升级.*未过不得启动终审/);
  const receipt = read('references/task-templates.md').split('### 采集验证回执')[1].split('## 4.')[0];
  assert.match(receipt, /无需为采集重跑.*正式契约.*verify.*check/);
  assert.match(receipt, /最后一次尝试.*命令指纹.*依赖环境.*实际覆盖/);
  assert.match(receipt, /后续失败.*未验证.*空测试集/);
});

test('routine review can stop early without skipping evidence or bounding high-risk work', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', file), 'utf8');
  const skill = read('SKILL.md');
  const tasks = read('references/task-templates.md');
  const brief = tasks.split('## 4.')[1].split('## 5.')[0].split('```text')[1].split('```')[0];
  const roles = tasks.split('## 5.')[1].split('## 6.')[0];
  assert.match(skill, /常规 M.*3 次.*证据不足/);
  assert.match(brief, /本路总预算.*批量只读.*优先.*P0\/P1.*不逐个打开图谱/);
  assert.match(brief, /常规 M.*3 次.*调用方.*回归/);
  assert.match(brief, /证据不足.*继续.*风险扩大.*升级/);
  assert.match(brief, /预算耗尽.*未验证.*不能.*无发现/);
  assert.match(brief, /常规 M 无发现.*一句话.*证据.*缺口/);
  assert.match(roles, /logic_reviewer.*正序与逆序.*实际状态.*缺失.*抛错/);
  assert.match(roles, /global_reviewer.*消费.*失败.*可观察/);
  assert.match(roles, /反例.*触发.*预期.*实际.*证据/);
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const guide = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
    assert.match(guide, /M.*3 (?:batched|次).*10–15/);
  }
});

test('lower-cost review stays opt-in and gate reuse requires current evidence', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills/agent-teams', file), 'utf8');
  const tasks = read('references/task-templates.md');
  const reuse = tasks.split('### 验证复用条件')[1].split('## 4.')[0];
  assert.match(read('SKILL.md'), /仅用户明确要求.*routine_review.*独立单审/);
  assert.match(tasks, /常规 M 逻辑单审默认.*针对性回归.*routine_review.*模式缺失.*基础 options.*方案前审、L、正式契约/);
  assert.match(reuse, /快照.*工作目录.*命令与参数.*依赖和环境.*最近一次完整执行成功/);
  assert.match(reuse, /失败或中断.*重新验证.*组合门禁.*独立审查.*正式契约/);
  assert.match(reuse, /未决委派.*禁止.*重复派发/);
});

test('parallel research reuses the resolved logic reviewer across model families', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', file), 'utf8');
  const skill = read('SKILL.md');
  assert.match(skill, /^\| `logic_reviewer` \| `research` \|.*源码.*协议.*边界/m);
  assert.match(skill, /^\| `logic_reviewer` .*global_reviewer.* \| `review` \|/m);
  for (const section of [
    skill.split('### 1. 探索')[1].split('### 2.')[0],
    read('references/task-templates.md').split('## 1. 只读调研')[1].split('## 2.')[0],
  ]) {
    assert.match(section, /并行 ≥2 路.*诊断.*高风险纯只读评估.*跨家族/);
    assert.match(section, /广度.*联网.*researcher.*源码.*logic_reviewer.*plan_critique.*plan_critique_high_risk/);
    assert.match(section, /role: "research"/);
    assert.match(section, /同质机械分片.*同模型/);
    assert.match(section, /实际.*作者.*跨家族/);
  }
});

test('delegation requires async structured targets and distinguishes no-write preflight', () => {
  for (const file of ['SKILL.md', 'references/task-templates.md']) {
    const doc = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', file), 'utf8');
    assert.match(doc, /delegate_task\.target.*JSON 对象.*providerInstanceId.*model.*options.*禁传.*null.*字符串化/);
    assert.match(doc, /非瞬时.*mode: "async".*禁用.*mode: "wait".*45 秒/);
    assert.match(doc, /普通只读调研.*照常/);
    assert.match(doc, /禁止任何磁盘写入.*-ReadOnly.*--read-only.*零写入.*既有索引.*--sync.*互斥/);
    assert.match(doc, /主会话.*批量.*验证 1 项.*连续同类失败 2 次.*熔断/);
  }
});

test('delegation recovers schema after compaction and dispatches each wave in one turn within budget', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', file), 'utf8')
    .replace(/\r\n/g, '\n');
  const skill = read('SKILL.md');
  assert.ok(skill.replace(/\n$/, '').split('\n').length <= 120);
  assert.ok([...skill].length <= 7500);
  assert.match(skill, /^4\. .*同波次并行任务在同一回合一次发完.*结束.*回合.*唤醒/m);
  assert.match(skill, /^5\. .*多次压缩或.*~400K.*优先.*结构化.*新线程/m);

  const protocol = skill.split('## T3 Code 委派协议')[1].split('\n## ')[0];
  const runtime = read('references/task-templates.md').split('## 运行时解析与容错细则')[1].split('\n2. ')[1].split('\n3. ')[0];
  for (const section of [protocol, runtime]) {
    assert.match(section, /非瞬时.*mode: "async".*禁用.*mode: "wait"/);
    assert.match(section, /压缩后首次 `delegate_task` 前核对.*`task`.*`role`.*`isolation`.*`mode`.*`clientRequestId`.*结构化 `target`.*`target\.options`/);
    assert.match(section, /参数或选项首次报错.*重读工具 schema 或 `orchestrator_capabilities`.*禁猜键名/);
  }
  assert.match(runtime, /同一模型回合一次发完.*全部 `delegate_task`.*mode: "async".*结束.*回合.*唤醒.*禁止.*每回合/);
  assert.match(runtime, /Antigravity.*`thought_level`.*Codex.*`reasoningEffort`.*禁用 `thinkingLevel`/);
  assert.match(runtime, /多次压缩或.*~400K.*主动建议.*结构化.*新线程/);
});

test('exclusive external state has one operator and immutable evidence for other roles', () => {
  const templates = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', 'references', 'task-templates.md'), 'utf8');
  const contract = templates.split('## 独占外部状态环境契约')[1].split('## ')[0];
  assert.match(contract, /桌面 GUI.*硬件.*仿真 MCP.*共享浏览器.*主会话或唯一指定执行者.*串行.*写权限/);
  assert.match(contract, /调研.*审查.*视觉.*不可变落盘工件.*截图快照.*禁止并发操作活动端点/);

  const ui = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', 'references', 'ui-playbook.md'), 'utf8');
  for (const name of ['A-Proto', 'A1', 'A2']) {
    const brief = ui.split('### 模板 ' + name)[1].split('```markdown')[1].split('```')[0];
    assert.match(brief, /CodeGraph：.*必填/);
    assert.match(brief, /调用预算.*非交互.*退出边界.*连续 2 次.*熔断/);
    if (name === 'A2') assert.match(brief, /git status --short.*dirty.*关键改动摘要.*git diff --stat/);
  }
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

test('skill entry inlines preflight commands, blocks native subagents/wait polling, and bounds re-reviews', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, 'skills', 'agent-teams', file), 'utf8');
  const skill = read('SKILL.md');
  const templates = read('references/task-templates.md');
  const checkpoints = read('references/checkpoints.md');

  assert.match(skill, /scripts\/resolve-models\.ps1.*\.sh/);
  assert.match(skill, /scripts\/ensure-codegraph\.ps1/);
  assert.match(skill, /disabledProviders.*disabledModels/);
  assert.match(skill, /spawn_agent/);
  assert.match(skill, /t3_thread_wait.*共享工作树只读审查在途期间禁止/);
  assert.match(skill, /仅 P0\/P1 触发修复与复审.*纯 P2 记录即可/);
  assert.match(skill, /超 2 轮.*新 P1/);
  assert.match(templates, /常用脚本/);
  assert.match(templates, /reason=sync_locked/);
  assert.match(checkpoints, /协议与审查边界/);
  assert.match(checkpoints, /跨线程同阻塞熔断.*t3_thread_launch/);
});

test('review convergence rules bound incremental budgets, P1 reachability, --digest, and clean headings', () => {
  const read = file => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
  const skill = read('skills/agent-teams/SKILL.md');
  const templates = read('skills/agent-teams/references/task-templates.md');
  const ui = read('skills/agent-teams/references/ui-playbook.md');
  const custom = read('presets/custom-models.md');

  assert.match(skill, /review-brief\.mjs --digest/);
  assert.match(templates, /review-brief\.mjs --digest/);
  assert.match(templates, /增量复审.*5–8 次/);
  assert.match(templates, /不重跑.*重型测试套件/);
  assert.match(templates, /P1.*真实用户或运行路径可达/);
  assert.match(templates, /非安全边界下的极端构造输入.*P2/);
  assert.match(ui, /^### 模板 B · 工程化实施与像素还原（builder）$/m);
  assert.doesNotMatch(ui, /^### 模板 B.*gpt-6\.3-astra/m);
  assert.match(custom, /disabledModels/);
  assert.match(custom, /noExpiry=true/);
  assert.match(custom, /neon-only/);
  assert.match(custom, /same_family_dual_review/);
  assert.match(custom, /temporary_expired/);
  assert.match(skill, /MEMORY\.md/);
  assert.match(skill, /--digest --hunks/);
  assert.match(skill, /warnings/);
  assert.match(templates, /MEMORY\.md/);
  assert.match(templates, /--digest --hunks/);
  assert.match(templates, /审查 P1 修复后必查 3 项/);
  assert.match(templates, /4–6 次/);
});

test('all Markdown relative links and heading anchors resolve across repository docs', () => {
  const docs = [
    'README.md',
    'README.zh-CN.md',
    'CHANGELOG.md',
    'presets/gemini-gpt-default.md',
    'presets/custom-models.md',
    'evals/README.md',
    'evals/BENCHMARKS.md',
    'skills/agent-teams/SKILL.md',
    'skills/agent-teams/references/task-templates.md',
    'skills/agent-teams/references/checkpoints.md',
    'skills/agent-teams/references/delivery.md',
    'skills/agent-teams/references/runtime.md',
    'skills/agent-teams/references/insights.md',
    'skills/agent-teams/references/ui-playbook.md',
  ];
  const slug = raw => raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/ /g, '-');
  const headingsCache = new Map();
  const getHeadings = absPath => {
    if (headingsCache.has(absPath)) return headingsCache.get(absPath);
    const seen = new Map();
    const set = new Set();
    let fenceChar = null;
    let fenceLen = 0;
    for (const line of fs.readFileSync(absPath, 'utf8').split(/\r?\n/)) {
      const fm = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fm) {
        if (!fenceChar) {
          fenceChar = fm[1][0];
          fenceLen = fm[1].length;
        } else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && fm[2].trim() === '') {
          fenceChar = null;
          fenceLen = 0;
        }
        continue;
      }
      if (fenceChar) continue;
      const m = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
      if (!m) continue;
      const base = slug(m[1]);
      const count = seen.get(base) || 0;
      seen.set(base, count + 1);
      set.add(count === 0 ? base : `${base}-${count}`);
    }
    headingsCache.set(absPath, set);
    return set;
  };

  const broken = [];
  for (const doc of docs) {
    const absDoc = path.join(REPO_ROOT, doc);
    let fenceChar = null;
    let fenceLen = 0;
    for (const line of fs.readFileSync(absDoc, 'utf8').split(/\r?\n/)) {
      const fm = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fm) {
        if (!fenceChar) {
          fenceChar = fm[1][0];
          fenceLen = fm[1].length;
        } else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && fm[2].trim() === '') {
          fenceChar = null;
          fenceLen = 0;
        }
        continue;
      }
      if (fenceChar) continue;
      for (const match of line.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const raw = match[1].trim().split(/\s+/)[0];
        if (/^(https?:|mailto:)/i.test(raw)) continue;
        const hashIdx = raw.indexOf('#');
        const rel = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
        const frag = hashIdx >= 0 ? raw.slice(hashIdx + 1) : '';
        const target = rel ? path.resolve(path.dirname(absDoc), rel) : absDoc;
        if (!fs.existsSync(target)) {
          broken.push(`FILE ${doc} -> ${raw}`);
          continue;
        }
        if (frag && target.endsWith('.md')) {
          let decoded;
          try {
            decoded = decodeURIComponent(frag).toLowerCase();
          } catch {
            decoded = frag.toLowerCase();
          }
          if (!getHeadings(target).has(decoded)) {
            broken.push(`ANCHOR ${doc} -> ${raw}`);
          }
        }
      }
    }
  }
  assert.deepEqual(broken, []);
});
