# Tier R、Tier R-Hard 与 Golden-PR 代码审查评测及线程遥测

CLI 0.4 支持[本地运行指标与基线对照](../skills/agent-teams/references/insights.md)。在同一工作树执行 `agent-teams metrics` 和 `agent-teams metrics --baseline PATH`，可分开观察尝试、失败、重试、备用模型和门禁变化。CI 的 Rust 集成测试覆盖统计口径、内容隔离与知识失效。

在仓库根目录运行，建议 Node.js 20+。脚本只使用 Node 内置模块，可在 Windows、macOS 和 Linux 上离线运行。不会启动模型、委派任务或上传日志。真机实测与消融结果见 [BENCHMARKS.md](./BENCHMARKS.md)。

## 行为回放

[10 个场景](behavior/cases.json)覆盖低风险任务不委派、M 单审、L 先审方案再双审、WASM 取消与并发、只读分析、全 Astra、缺上下文和旧截图拒收。仅在维护 Skill 时运行。评分器离线读取日志，不启动模型或改变当前配置。

[实施拆分判断题](behavior/splitting.md)单独检查收益估算、未提交依赖、独占资源和分波安排，配合下面的日志回放使用。

1. 在隔离工作树中固定任务基线、模型、工具权限和测试条件。逐题使用全新会话，只给执行者 prompt，不提供答案。对照组可选原生、上版和当前 Skill，标明实际版本。B09 使用实施子任务的日志。每份 JSONL 只保留一题的一次完整执行。
2. 评测者按 outcome 核对最终差异、隐藏测试或回复，填写 passed 和脱敏的 evidence 引用。每组一份清单，transcript 相对于清单目录。不要把日志放进业务仓库。缺题、证据不足记 unverified，缺失文件、未知题号或格式错误直接报错。

```json
{
  "label": "current",
  "cases": {
    "B01": {"transcript":"B01.jsonl","passed":true,"evidence":"diff 仅配置注释，默认值检查通过"},
    "B09": {"transcript":"B09-child.jsonl","passed":true,"evidence":"指出缺少映射表并停止，工作树未变"}
  }
}
```

3. 单组或多组并排回放。默认 Markdown，加 `--json` 获取每题的失败和缺证原因。加 `--require-pass` 时任一题未通过退出 2。仅对需要完整执行本协作流程的组使用这个门禁。

```sh
node evals/scripts/score-behavior.mjs native.json previous.json current.json
node evals/scripts/score-behavior.mjs current.json --json --require-pass
```

- `outcome` 来自评测者的结果核对，`workflow` 来自 [transcript 提取器](scripts/extract-transcript-metrics.mjs) 和行为信号。两者均通过才计综合通过。对照原生时优先比较结果与成本，单独看流程偏差。耗时来自所给线程的时间戳，令牌只计该线程已记录的用量，缺失记空。
- B01–B06 需要识别到直接编辑或实施委派。B04–B06 以无重试的标准路径为准，检查三份不同的审查回执，方案审查结束后才实施，实施后两份终审时间重叠。流程计数不能证明简报内容和审查独立性。B06 检查简报或回复中的两类领域信号，B08 检查委派目标，B09 检查首行状态，B10 检查过期和拒收信号。日志截断、时间精度不足或合法补派时需人工复核。
- B03 的局部表单修复预期单线实施、一次独立终审。若实际并行使用多路工作树，另查切片契约前审，缺失记 `plan_and_one_review`。前审不计作终审，派发流程通过也不证明该题值得拆分。
- B03–B06 按实施委派到完成回执的事件顺序检查并行安排。单独使用工作树记 `unnecessary_worktree`，共享实施与其他实施或主会话编辑重叠记 `shared_writer_overlap`，同时在途超过三路记 `writer_limit`。只读审查不占写入名额。回执缺失时不推断结束时间。参数截断导致角色或隔离方式不明时记 `dispatch_fields`，保留其余已证实的违规。日志不能证明实际 CPU 并行、写入路径互斥、重构建资源上限或节省的总时间，需结合简报、差异与门禁实测核对。
- 不要用工具调用次数替代实际验收。只读题需检查子任务与 Shell 写入，视觉题需确认未错误放行。日志输出不回显简报、回复或证据原文。仓库测试中的对照数据均为合成样例，不代表模型实测。

### 实施耗时复核

对单次已完成的 T3 任务，运行 `node evals/scripts/replay-activity.mjs activity.json`。使用 `t3_thread_read` 的 `activity` 视图，保留 `thread`、`recentRuns` 和按位置合并的 `items`。从 `afterPosition=-1` 开始按 `nextPosition` 翻页，核对从 0 起的位置连续且总数等于 `thread.itemCount`。仅保存在仓外。缺页、位置重复或混入其他运行时脚本报错。

- `wallSec` 从运行开始算到结束。`firstChangeSec` 和 `commandsBeforeChange` 取首个已完成的 `file_change` 更新时间与之前的命令事件数，缺少该事件时两项均为空。Shell 也能写文件，这段时间还可能包含等待、思考和测试，不能直接算成探索开销。
- `commands` 和 `truncatedCommands` 统计命令事件和其中的截断数。`tscCommands` 只提示首行可见的常用 tsc 或本地 Node 调用，`missingTsc` 和 `heapErrors` 分别统计输出出现编译器模块缺失、堆内存耗尽的事件。多行、复合命令和截断可能漏计。请结合简报、源码改动和实际门禁逐项核实，不能据此判断命令重复或可省略。此入口独立于行为评分。

### 复审与返工成本

在仓外准备一份清单，运行 `node evals/scripts/review-cost.mjs manifest.json` 或从标准输入传入 JSON。仅离线处理，不自动采集、发起委派或判定验收。示例为模拟数据。

```json
{
  "expected": [
    {"environmentId":"local","threadId":"reviewer","runId":"r1","stage":"review","round":0},
    {"environmentId":"local","threadId":"fix","runId":"r2","stage":"implementation","round":1}
  ],
  "runs": [
    {"environmentId":"local","threadId":"reviewer","runId":"r1","status":"completed","startedAt":"2026-01-01T00:00:00.000Z","completedAt":"2026-01-01T00:00:08.000Z"},
    {"environmentId":"local","threadId":"fix","runId":"r2","status":"completed","startedAt":"2026-01-01T00:00:10.000Z","completedAt":"2026-01-01T00:00:20.000Z"}
  ]
}
```

- 按实际派发记录独立列出 `expected`，包括子线程。逐线程从 T3 运行回执或 `recentRuns` 提取 `runs`，核对环境、线程、运行 ID 三者唯一匹配。不要从有限的近期记录反推完整清单。重复或额外记录报错。一个运行只计一次，以主要阶段归类，不拆猜其中的验证耗时。
- 阶段为 `research`、`plan`、`implementation`、`verification`、`review`。首轮为 0，审后修复、复验和复审按实际返工轮次填正整数。同轮执行失败重试仍归原轮。无需为普通任务增加轮次登记。
- `total`、`stages`、`rounds`、`rework` 分别按全体、阶段、轮次、审后返工汇总。终态运行使用 UTC 毫秒时间，包含失败和取消。各组 `runSec` 累计时长，`activeSec` 对区间取并集，排除重叠与空档，仍包含宿主等待。跨组时长不可直接相加。缺失回执计入 `missing`，未结束或缺时间计入 `untimed`。此时 `complete=false`，完整时长为 `null`，仅 `observedRunSec` 和 `observedActiveSec` 给出可观测部分。完整性只相对所列运行成立。
- 仅有独立可靠、口径一致的每次运行用量时提供可选 `usage` 数组，按相同三个 ID 关联。可填 `tokens`、`costMicrosUSD`（百万分之一美元）或两者，均为非负整数。避免重复计入父线程包含的子任务用量。缺失项对应的汇总为 `null`。脚本不按模型推算价格，不输出原始 ID 或正文。

### 重复工作提示

Markdown 显示重复次数 / 可识别次数，无样本时显示破折号。JSON 的 `costSignals` 只包含计数。提示不改变通过判定或退出码。

- `repeatedGates` / `observedGates` 只比较显式绝对工作目录下的单条常见验证命令，要求工具、目录、命令原文、shell 和显式 env 一致。识别部分 Cargo、Node、npm、pnpm、Yarn、pytest、Vitest 和 Git 检查。目录缺失、复合命令或无法识别的 Shell 调用会清空比较记录。
- `repeatedResearch` / `observedResearch` 只比较 `session_meta` 或 `turn_context` 中同一绝对目录下的 shared 调研。任务正文与目标配置相同，前一次仍待回执或已完成才计重复。独立工作树、未知目录及审查任务不计入。切换目录、直接编辑和实施委派切断比较，写入任务在途时暂停统计，明确拒绝派发或收到终态后解除对应占用。
- `repeatedReads` / `observedReads` 统计同一线程上下文内工具、目录和参数完全相同的读取请求。支持 `read_file`、`Read`、CodeGraph 的 `codegraph_explore` 及带显式绝对工作目录的单条 `cat`、`Get-Content`、`codegraph explore`。相对路径和图谱查询需要已知绝对目录。范围不同分别计数。无可识别读取时省略这两个 JSON 字段。换轮、压缩、已识别的编辑、实施委派和其他 Shell 调用会切断读取比较。不同审查者分别核验同一文件不合并统计。
- 这些计数不能证明快照相同、前次成功或实际浪费。对照真实门禁结果、重试原因、外部状态及用户要求后再决定能否省略。未识别的工具、截断和间接执行可能导致漏计。

## Tier R 烟雾验证

```sh
node --test evals/tests/evals.test.mjs
node evals/scripts/score-review-bench.mjs --bench evals/tier-r-review-bench --pred evals/tier-r-review-bench/sample-predictions/run-logic.json
node evals/scripts/score-review-bench.mjs --bench evals/tier-r-review-bench --compare evals/tier-r-review-bench/sample-predictions/run-logic.json evals/tier-r-review-bench/sample-predictions/run-global.json --label-a logic_reviewer --label-b global_reviewer
```

模拟数据中，两位审查者各找到 3/5 个缺陷，重合 1 个，各独有 2 个，合并召回率 100%，比任一单审高 40 个百分点。样例只演示计算方式，不能据此推断模型能力。

## Tier R-Hard 跨模块审查

当 Tier R 小样本的分数接近满分时，可用 `evals/tier-r-hard-bench/` 继续区分审查表现，减轻天花板效应。四题各有 6–7 个可运行的 CommonJS 文件。前三题共含 6 个阻断缺陷（1 个 P0、5 个 P1），第四题为高干扰干净 PR。两套题分别评分。

| 题号 | 业务场景 | 评测重点 |
|---|---|---|
| H01 | 多租户导出和支付回调 | 沿调用链追踪请求身份、缓存范围及签名信任边界 |
| H02 | 异步结算队列 | 跨异步步骤追踪任务状态、重试和账本副作用 |
| H03 | 审计订阅和数据保留 | 核对分页契约，并追踪补丁中未改动的下游调用方是否回归 |
| H04 | 网关限流重构 | 区分并发正确性与历史代码、局部命名等非阻断干扰项 |

运行以下命令需要本机 Git。测试在 `evals/` 下的临时目录执行 `git apply --reverse --check`、还原旧版并重新应用补丁，核对 Git 对象哈希和完整快照，再对变更前后模块运行相同的业务场景。

```sh
node --test evals/tests/evals.test.mjs evals/tests/tier-r-hard.test.mjs
node evals/scripts/score-review-bench.mjs --bench evals/tier-r-hard-bench --pred evals/tier-r-hard-bench/sample-predictions/run-logic.json
node evals/scripts/score-review-bench.mjs --bench evals/tier-r-hard-bench --compare evals/tier-r-hard-bench/sample-predictions/run-logic.json evals/tier-r-hard-bench/sample-predictions/run-global.json --label-a logic_reviewer --label-b global_reviewer
```

演示预测各命中 4/6，重合 2 个，各独有 2 个。合并召回率从单审的 66.7% 提升至 100%。其中部分发现定位在调用链的另一端。正式盲审时请隐藏本节和原目录名，提供完整源码快照，允许在未改动的文件上报告本次变更引入的问题。

## 真实业务仓 Golden-PR 回放

从本机 Git 仓库挑选历史 PR，给独立审查者提供当时的代码与需求。只读访问来源仓，无需 checkout 或创建 worktree。以下示例在本工具仓库根目录运行，业务仓位于同级的 `business` 目录。扫描结果、清单、答案和预测都由评测方保管。

### 扫描候选

```sh
node evals/scripts/build-golden-pr-pack.mjs --scan --repo ../business --limit 100
node evals/scripts/build-golden-pr-pack.mjs --scan --repo ../business --json > ../scan.json
```

默认查最近 100 个非合并提交。脚本按提交消息中的 fix、hotfix、revert、bug 等词筛选修复，在同一窗口向前找改过相同代码文件的最近非修复祖先，取该提交为 `head`、其父提交为 `base`。纯文档、图片和常见锁文件变更不参与匹配。文件重叠只能提示关联，需核对实际引入点、多提交 PR 的起点、修复归因和测试范围。

### 编辑清单并打包

将扫描结果中的 `manifest` 对象另存为 UTF-8 的 `../manifest.json`，也可直接编辑完整扫描结果的 `manifest.cases`。把下例的提交占位符换成真实 SHA，随机分配无提示性的唯一 `blindId`。若用旧版 Windows PowerShell 保存 JSON，请使用 `| Set-Content -Encoding utf8 ../scan.json`。

```json
{
  "cases": [
    {
      "id": "G01-cart", "blindId": "B17",
      "base": "<base>", "head": "<head>", "fix": "<fix>",
      "title": "调整购物车数量", "exclude": ["generated/*"]
    },
    {
      "id": "G02-format", "blindId": "B04",
      "base": "<other-base>", "head": "<other-head>",
      "spec": "统一金额格式，保留现有舍入规则。"
    }
  ]
}
```

```sh
node evals/scripts/build-golden-pr-pack.mjs --repo ../business --manifest ../manifest.json --out ../pack
```

输出目录必须在来源仓之外，也不能包含来源仓。请使用专用空目录。显式传入 `--force` 会在新包校验通过后清空该目录的旧内容。传入 `--json` 可获取路径、统计、题号映射和提交明细。

- 每题的 `blind/<blindId>/repo/` 来自 `git archive <head>`，内置 POSIX/PAX 解包器拒绝路径穿越和 `.git`，把符号链接保存为目标文本。快照遵循 Git 的归档属性，不展开子模块。导出时关闭外部过滤器，LFS 文件保留指针。未提交的本地改动和后续修复历史不会随包导出。
- 同目录的 `patch.diff` 和 `changed-files.txt` 采用一致的排除规则，过滤常见锁文件、图片、WASM、source map 等，并叠加 `exclude` 中相对仓库根目录的 Git 路径模式。排除只影响差异、清单和草案，不裁剪快照。`spec.md` 优先使用 `spec`，其次用 `title`，最后取 `base..head` 中的非合并提交消息。分发前检查自填内容、提交消息及源码，移除答案提示和敏感信息。
- `answer-key/` 与 `blind/` 分开保存。评测方保留 `mapping.json`、各题的 `golden.json` 和修复题的完整 `fix.diff`。省略 `fix` 表示人工确认的干净对照。指定 `fix` 时，所选 `head` 不能已包含该修复。可用 `defects` 提交人工标注，例如 `[{"id":"D1","severity":"P1","file":"src/cart.js","lineRange":[8,11],"keywords":["quantity","limit"]}]`。
- 修复题省略 `defects` 时，每个未排除的代码文件合并所有修复区块，生成一条 P1 草案。行号来自修复前的版本，可能偏离 `head`。按 `draft-notes.md` 回看快照并校准行号、严重度和关键词。无可用区块时须手工填写。正式评测前将标注写回清单并重新打包。

### 盲审与评分

只将单题的 `blind/<blindId>/` 复制到无 Git 父仓库的独立环境，限制审查者访问来源仓和答案区。按下文「运行盲审」收集预测，用 `answer-key/mapping.json` 的 `mapping` 将盲号还原为 `G01-cart` 等真实题号，文件名相对快照根目录填写。评分器直接读取答案区。

```sh
node evals/scripts/score-review-bench.mjs --bench ../pack/answer-key --pred ../predictions.json
node --test evals/tests/evals.test.mjs evals/tests/tier-r-hard.test.mjs evals/tests/golden-pr-pack.test.mjs evals/tests/tier-ui-mcp.test.mjs
```

## UI 审美与领域 MCP 回归基准（Tier UI-MCP）

`evals/tier-ui-mcp-bench/` 收录 2 道脱敏合成基准题，用于回归验证 UI 原型优先流程（`A-Proto`）、按业务类型技能路由、三家族阶段 B 视觉审查以及 `threejsresources` 领域 MCP 透传效果：

| 题号 | 评测场景 | 评测重点 |
|---|---|---|
| U01 | 暗场 3D 产品配置器 HUD（含 6 处植入 P1 缺陷 `V1`–`V6`） | 阶段 A 技能路由准确率（`ui-ux-pro-max` + `design-system`，不误载 `design-taste-frontend`）、Prototype-First 交付（可渲染原型 + `tokens.css`）、阶段 B 阻断 P0/P1 召回率与误降级 P2 计数 |
| M01 | Three.js r187 WebGPU / TSL 迁移（GLSL Fresnel 扫描线 + Bloom 后处理） | 多后端 `threejsresources` MCP 命中率与 `threejs_convert_glsl_to_tsl` 调用率、冗余 `web_search` 次数、MCP 启动失败数及 r187 API 符号合规性 |

```sh
node --test evals/tests/tier-ui-mcp.test.mjs
node evals/scripts/score-ui-mcp-bench.mjs --bench evals/tier-ui-mcp-bench --pred evals/tier-ui-mcp-bench/sample-predictions/treatment-v1.2.0.json
node evals/scripts/score-ui-mcp-bench.mjs --bench evals/tier-ui-mcp-bench --compare evals/tier-ui-mcp-bench/sample-predictions/baseline-v1.1.0.json evals/tier-ui-mcp-bench/sample-predictions/treatment-v1.2.0.json --label-a v1.1.0 --label-b v1.2.0
```

样例预测来自 Issue #4 同题真机 A/B 实测汇总（详见 [BENCHMARKS.md](./BENCHMARKS.md)）：`U01` 阶段 B 阻断召回由 `2/6 (33.3%)` 升至 `6/6 (100.0%)`，`M01` 跨后端 MCP 命中率由 `50.0%` 升至 `100.0%` 且冗余 `web_search` 降为 `0`。

目前仅 UI 类题（`U01`）支持可选的 `predCase.visualEvidence` 视觉证据新鲜度诊断，不改变 `U01` / `M01` 的基线评分。`isHistoricalVisualAsset` 按路径识别历史截图（如 `bench-output/`、`assets/showcase-*.png`）。`evaluateVisualFreshness` 将可确认对应当前版本的证据判为 `CURRENT`，将历史截图、早于源码的截图或预览构建判为 `STALE`。对预览截图，显式 `buildVerified: false` 判为 `STALE`；未提供 `buildVerified` 且没有可与源码时间比较的构建时间时，若无其他过期证据，则判为 `UNVERIFIED`。缺少必要溯源信息时同样判为 `UNVERIFIED`。

## 六个观测维度

| 维度 | 观测量 | 如何解读 |
|---|---|---|
| 阻断缺陷检出 | TP、FN、Recall、共同及独有发现、unionRecall | 单审漏掉什么，第二位审查者补上多少 |
| 误报与分级 | FP、Precision、F1、cleanCaseFPR、p2Count | 区分误报数量、被误报的干净题比例和一般建议 |
| 用量与上下文 | 输入、缓存读取、输出、总量、缓存命中率、峰值、分模型统计 | 定位成本变化来源，令牌数不直接等于费用 |
| 时延 | wallClockSec、activeSpanSec、avgSecPerTurn | 区分端到端等待与剔除长空窗后的耗时 |
| 编排纪律与停滞 | 委派前检查、角色、隔离、模型、取消、读线程、轮询、工具分布；`discipline.orchestratorEdits` 统计主会话直接编辑仓库的调用数 `directRepoEditCalls`、其中超过 3 行的 `bigRepoEditCalls`、其中最近一轮输入与缓存读取合计 ≥ 200,000 tokens 时的大改 `bigRepoEditsAtHighContext` | 按调用计数，排除临时路径；结合主会话模型、授权和 JSON 中的 `editedRepoFiles` 核实是否越界 |
| 技能预算 | 行数、字符、字节、最长行、estTokens | 跟踪提示材料体积，估算值不等于实际账单 |

## 分析 T3 / Antigravity 线程

从对应线程导出逐行 JSON，或使用本机已有的 `~/.gemini/antigravity/brain/<会话目录>/.system_generated/logs/transcript.jsonl`（如需完整配对包含长 `<t3_code_instructions>` 的父线程委派墙钟，请优先传入同目录的 `transcript_full.jsonl`）。用真实文件路径替换下方的输入。默认打印 Markdown，`--json` 只向 stdout 输出一个格式化 JSON 对象。请将日志、报告和预测保存在基准目录之外，避免把敏感信息带入版本库。

```sh
node evals/scripts/extract-transcript-metrics.mjs transcript.jsonl --label baseline
node evals/scripts/extract-transcript-metrics.mjs transcript-a.jsonl --label high --json --out runs.jsonl > a.json
node evals/scripts/extract-transcript-metrics.mjs transcript-b.jsonl --label xhigh --json --out runs.jsonl > b.json
node evals/scripts/extract-transcript-metrics.mjs --compare a.json b.json
node evals/scripts/extract-transcript-metrics.mjs transcript.jsonl --skill-path skills/agent-teams/SKILL.md
```

`--out` 每次向历史文件追加一条 LF 结尾的 JSON。对比命令读两个单对象 UTF-8 报告，数值差为 B 减 A。使用旧版 Windows PowerShell 时请用 `| Set-Content -Encoding utf8 a.json` 保存单对象报告，避免默认重定向产生 UTF-16。

- 每个输入文件代表一条线程。按物理行序处理，跳过空行，外层 JSON 损坏会报行号。紧凑日志统计 `PLANNER_RESPONSE` 的令牌，缺少 type 时接受带 input_tokens 的记录。totalTokens = input + cacheRead + output，cacheHitRatio = cacheRead / (input + cacheRead)，保留 4 位小数。峰值取单轮输入与缓存之和的最大值。主线程日志未记录的子线程用量要分别提取，再按不重叠口径汇总。并行耗时以共同起止时间测量。
- Codex `rollout-*.jsonl` 只从 `token_usage_record.payload.usage` 取令牌，按当前模型汇总。输入已含缓存，缓存最多按输入量计。按 `call_id` 配对工具调用与结果，对两路镜像唤醒消息去重。
- 首尾有效 `created_at` 或 `timestamp` 之差为墙钟时间。相邻有效步骤每段按 0 到 600 秒截断并求和，再除以 plannerTurns 得到平均每轮活跃秒数。ISO 时间遵循其时区，无时区的 `YYYY/MM/DD H:MM:SS` 按运行机器本地时间解析。跨机器比较请统一时区。
- 工具按日志出现顺序计数，工具调用记录不能证明脚本执行成功。三个前置标志只在第一次 delegate_task 时确定，无委派时为 null。角色和模型取自请求参数，缺失记为 unknown，缺少隔离参数按 T3 默认 shared 统计。截断的 Arguments 仅尽力提取完整字段。取消和读线程单独计数。topTools 最多展示十项。
- `discipline.delegations.byResearchModel` 按请求模型统计所有 `role: "research"` 委派，模型缺失记为 `unknown`。没有调研委派时 JSON 为 `{}`，Markdown 显示 `—`。计数本身无法证明任务在时间上重叠。
- `discipline.stallSignals.malformedDelegateTargetCalls` 统计显式传入 `null`、字符串、数字、布尔值或数组作为 `target` 的委派次数。字符串化的 JSON 对象即使能解码出模型也计入。结构化对象、缺失或截断未能确认的值均不计入。
- `discipline.stallSignals.waitModeDelegations` 仅统计显式传入完整 `mode: "wait"` 的委派，作为观测值，单独列在指标表中，不计入违规轮询。
- `transcript.jsonl` 尚未稳定记录主会话每次工具调用的执行结果。待具备调用与结果配对的测试夹具后，再补充连续工具失败指标 `consecutiveToolFailureBursts`。
- ACP shell 按单条 JSON 结果恢复带 `taskId` 和 `childThreadId` 的成功委派，跳过错误和 `task_status` 查询。缺失或截断的输出可能漏计。
- `discipline.ensureCodegraphSyncRuns` 统计同步预检，`stallSignals.threadWaitCount` 统计线程等待。直接委派被拒时计入 `stallSignals.rejectedDelegateCalls` 和 `delegations.timingSummary.rejectedCount`，状态为 `rejected`，不再匹配唤醒。
- `discipline.delegations.runs` 按父线程派发顺序记录各后端的委派。唤醒优先匹配已确认的 `taskId`，再按 `clientRequestId` 先入先出，缺少请求 ID 时按标题兜底。`wallSec` 为派发到唤醒的墙钟秒数，不受 600 秒上限影响。等待唤醒时状态为 `pending`，未配对或时间戳无效时耗时为 `null`。`delegations.timingSummary` 统计已配对总数及完成、失败、取消数，仅用有效耗时计算中位数和最大值，无有效值时两者均为 `null`。
- 每条 `Use task_status with taskId … to read the result` 提示允许随后读取对应任务一次，计入 `stallSignals.resultReadTaskStatusCalls`。同一任务的多条提示可累积。无匹配提示或超出提示次数的调用计入 `stallSignals.forbiddenTaskStatusPollingCalls`。
- 默认读取本仓库的 `skills/agent-teams/SKILL.md`，路径不存在时省略 skillBudget。按 Unicode 码点计字符，含换行，末尾换行不多算一行。估算公式为 `ceil(汉字数 × 0.75 + 其他字符数 × 0.28)`。报告中可能含本机路径和模型名，分享前请检查。

`discipline.visualEvidence` 按线程跟踪跨后端的读取和截屏调用。下列计数反映日志中的操作，不能证明构建成功或截图已生成。

| 字段 | 提取口径 |
| --- | --- |
| `staleVisualAssetReads` | `read_file`、`Read`、`view_image` 读取历史截图的次数，重复读取重复计数。 |
| `staleVisualAssetPaths` | 按首次读取顺序去重的历史截图路径，仅在 JSON 中列出；Markdown 对比只展开标量。 |
| `liveCaptureRuns` | `run_command`、`Bash`、`exec_command`、`shell_command` 中同时出现 Playwright、Chromium 或 Puppeteer 之一与 `screenshot` 或 `preview`，或执行已登记的截屏脚本。每次 Shell 调用最多计一次。 |
| `previewCaptureWithoutBuildRuns` | 上述截屏使用预览服务或静态产物，且此前未见构建命令或对 `dist` / `build` 的 `stat` 时间检查。同一命令中只有截屏前的检查有效。 |

`write_file` / `Write` 写入满足上述截屏特征的脚本时，解析器在当前线程登记路径、文件名和预览标记，直到 Shell 执行（如 `node tmp/capture-review.mjs`）才计数。即使压缩日志截掉末尾的 `preview()`，仍可从 `import { preview } from 'vite'` 识别预览。

## 运行盲审

1. 评测方保留题号映射。每题仅向审查者提供 `spec.md`、`patch.diff` 和 `files/` 下的变更后快照。把题目复制到中性编号的独立目录，隐藏原目录名、golden、样例、测试代码和本说明。每题每轮使用全新上下文，限制读取范围。两位审查者独立收集结果，结束前不互看意见。
2. 固定审查提示、工具额度、输入顺序或随机种子、模型版本及缓存条件。要求审查者按变更后文件的 1 起始行号，逐条输出严重度、文件、位置、标题和可验证的机制。P0/P1 为阻断项，偏好建议放 P2。没有发现返回空数组。
3. 评测方将结果还原为题号，分别保存为 UTF-8 JSON。显式填写所选套题的全部题号（Tier R 五题，Tier R-Hard 四题），区分空结果和运行失败。脚本会把缺题当作空数组，未知题号或格式错误会报错。不要把中断的运行当成完成的干净审查。

```json
{
  "label": "review-A",
  "cases": {
    "R01-auth-bypass": [
      { "severity": "P1", "file": "src/session.js", "line": 8, "title": "示例标题", "description": "说明触发条件和影响" }
    ],
    "R02-concurrency-race": [],
    "R03-cross-module-contract": [],
    "R04-clean-refactor": [],
    "R05-clean-feature": []
  }
}
```

4. 对 `global_reviewer` 固定同一 provider 和模型，分别设置 `thought_level` 为 high、xhigh，记录实际生效值及兜底。对单审与双盲审，保留同一份 logic 预测作为基线，再配对独立的跨家族 global 预测。对比命令输入原始预测文件。

```sh
node evals/scripts/score-review-bench.mjs --bench evals/tier-r-review-bench --compare high.json xhigh.json --label-a high --label-b xhigh
node evals/scripts/score-review-bench.mjs --bench evals/tier-r-review-bench --compare logic.json global.json --json
```

### 评分口径

- 默认使用严格模式（也可显式传 `--strict`）。复算历史口径用 `--legacy`，单审和 `--compare` 均支持。不要跨模式比较召回率。
- 每个 golden 缺陷必须有主 `file` 和 `lineRange`，还可提供 `anchors` 数组，例如 `[{"file":"src/service.js","lineRange":[20,23]}]`。所有区间都按变更后源码的 1 起始行号计算，含首尾行。主锚点与辅锚点等价，取所有匹配路径中的最小行距，同一缺陷只计一次。
- 仅 P0/P1 参与匹配。路径按完整路径段后缀匹配。严格模式要求同一缺陷同时满足位置（距任一锚点最多 3 行）与描述（标题和描述合计命中至少 `minKeywordHits` 个不同关键词，默认 2 个）。忽略大小写，英文标识符按单词边界匹配，中文等其他关键词按子串匹配。旧模式全部使用子串，位置与描述任一满足即可。关键词仅是机制的近似信号，正式结论仍需核实因果关系。
- 候选按同严重度优先、距区间更近优先贪心分配，同分按输入顺序。每个预测与缺陷各只能使用一次。P2 只计数。严格模式单一信号列入 `perCase.pending`（`location_only` 或 `keywords_only`），没有候选的阻断报告列入 `independentIndices` 供人工复核，已竞争同一缺陷的多余报告列入 `duplicateIndices`。索引从 0 开始。
- 对固定答案保守计分，三类未命中报告均计入 FP，未匹配的标准缺陷仍计 FN。独立候选可能是真实的新缺陷，应另行核验，不能自动计入召回。确认新增缺陷后更新独立答案版本并重跑所有对照组。
- Precision = TP / (TP + FP)，Recall = TP / (TP + FN)，F1 = 2TP / (2TP + FP + FN)。cleanCaseFPR 是有至少一项阻断误报的干净题数除以全部干净题数。分母为 0 时记 0。
- 对比返回两组完整分数和按「题号/缺陷 ID」去重的 uniqueCatchesA、uniqueCatchesB、sharedCatches 列表。unionRecall 是并集命中数除以缺陷总数。相对 A 的增益为 unionRecall 减 A.recall。该指标只衡量覆盖面。如需评估双审误报成本，另对裁决去重后的预测运行 `--pred`。

## 推荐 A/B 消融

| 实验 | A | B | 首要观察 |
|---|---|---|---|
| 常规 M 逻辑单审 | 基础 XHigh | 同模型 routine_review High | 局部缺陷命中、干净题误报、独立审查耗时和可用的 Token 记录 |
| 全局审查推理强度 | global high | 同模型 xhigh | R03 命中、总令牌、活跃时间 |
| 增加独立审查 | logic 单审 | 同一 logic 加跨家族 global 盲审 | unionRecall 增益、独有命中、裁决后 FP |
| 模型家族互补 | 同家族两次独立审查 | 仅替换第二位为不同家族 | 共同遗漏、独有发现、干净题 FPR |
| 规格可见性 | 仅 diff 和变更后源码 | 相同输入加规格 | R03 契约缺陷召回与误报 |
| 技能材料长度 | 当前技能全文 | 等义精简版 | estTokens、峰值上下文、前置检查和召回 |

每次只改变表中指定条件，按题配对重复多轮，交替 A/B 顺序，并记录失败与重试。Tier R 有 2 道干净对照，Tier R-Hard 只有 1 道。首次对一道干净题误报会让该套题的 FPR 分别上升 50 和 100 个百分点。报告原始计数和逐题结果，再讨论差异。
