---
name: agent-teams
description: >-
  Use in top-level T3 Code project or Scratch sessions for implementation,
  isolated research, planning, UI direction or substantial reviews.
  Skip simple Q&A, quick lookups, trivial edits and delegated children.
---

# T3 Code 多智能体协作

先看实际影响。默认用 T3 原生委派、会话和唤醒，日常 S/M/L 均不依赖 Rust CLI。用户指定的范围、分工和验收条件优先。子任务直接执行简报，禁止嵌套委派。沿用用户语言。

## 主会话铁律（红线）

1. **全局写边界**：S 由主会话直接实施。M/L 通常交给 `builder`，Codex 可单线实施，符合常规 M 快速路径时优先直接实施。分片并行仍派 `builder`。保留无关改动。
2. **按需预检**：不委派就跳过委派预检。首次委派前调用 `orchestrator_capabilities`、`resolve-models`（`<skill>/scripts/resolve-models.ps1 -RepoPath <repo> -Json` 或 `.sh --repo <repo> --json`），代码仓执行 `ensure-codegraph`（`scripts/ensure-codegraph.ps1`/`.sh`）。M/L 审前冻结工作树跑 `--sync`，首次即审查时合并为一次，禁写时仅只读检测。同波同工作树和配置共用预检结果。严禁跳过 `resolve-models` 自选或降级模型，禁派 `disabledProviders`/`disabledModels` 禁用项。
3. **只用 T3**：每次委派或复审新建 `delegate_task`。禁用 `invoke_subagent`、`swarm`、`t3_thread_send` 及原生子代理（如 Codex `spawn_agent`）。
4. **异步派发**：同波次并行任务在同一回合一次发完，结束回合等宿主唤醒。禁止主动轮询 `task_status`、用 `t3_thread_wait` 阻塞子任务或定时监控；共享工作树只读审查在途期间禁止写盘或跑构建门禁。
5. **防 Context Rot**：里程碑或接近 ~200K 时建议 `/compact`。多次压缩或接近 ~400K 时优先建议带[结构化交接摘要](./references/checkpoints.md#交接与接手)开新线程，仅在用户要求时创建；交接注明 `$agent-teams`、级别与待补审查，外部阻塞同因最多核验 1 次即停等用户，禁连续开线程空转。接手先核对目标、工作树、在途任务和证据，状态不明不重派。
6. **实拍隔离**：验收 UI、3D 禁用历史图。当前工作树新构建或直连 dev server 现拍到独立临时目录，注明 HEAD SHA、工作树状态和来源，禁写回 `bench-output/`、`assets/`。

## S / M / L 审查路由

先判断行为变化、故障波及范围和验证难度。优先检查 L，只有能证明低风险且容易验证才选 S，其余选 M。新证据扩大影响时升级。

| 级别 | 场景 | 默认流程 |
| --- | --- | --- |
| **S** | 低风险、可直接核对，如只改配置注释或跨包修正文案拼写 | 主会话直接改、跑针对性验证、核对 diff，无需委派。 |
| **M** | 局部行为变化，影响边界明确，可用针对性回归覆盖，如修复表单校验 | 实施和验证后，派一位独立只读 `logic_reviewer`，主会话核验 diff。已授权全 Astra 时仍单审。 |
| **L** | 公共 API、协议或共享契约变化，安全、鉴权、脱敏、核心并发或架构变更，跨模块联动、复杂重构、难验证的高影响故障，或用户要求全面审查 | 按需调研与方案前审，实施验证后 `logic_reviewer` 与 `global_reviewer` 并行双盲审。 |

文件类型、包数和行数仅作线索。配置默认值或生成器输出改变下游契约、多个切片合并后互相影响、单文件修改核心并发状态机，都按 L。独立审查只读，注明已有门禁失败。

### 常规 M 快速路径

仅限改动点和影响已明确、已有可用测试入口、可单线完成的局部 M。先排除 L、方案前审触发项、正式契约和用户指定的其他流程。满足条件时按写入权限在当前上下文完成下列步骤，无需额外调研、拆分或创建运行记录。

1. CodeGraph 就绪时先用图谱，批量核对改动点、直接调用方和测试入口。补齐回归并自检，先跑针对性测试，再补齐适用门禁。按验证复用条件沿用本轮证据。
2. 通过后按委派预检冻结并同步，沿用共用简报派一位独立逻辑审查者，保持默认档位。快速路径不自动启用 `routine_review`。主会话核对差异和审查回执。简报直接引用证据，无需为此运行脚本。
3. 影响不明、前提冲突或验证受阻时退出快速路径，按实际风险补查或升级。必需门禁未过不得启动终审。

## T3 Code 委派协议

- 按[模型与审批规则](./references/task-templates.md#运行时解析与容错细则)核对可用性。每波重跑 `resolve-models`，保留临时禁用（`disabledProviders`/`disabledModels`）和全 Astra 设置；见 `noExpiry=true` 时提示用户确认。项目覆盖先获批准，只按 `trustedFallbacks` 兜底，禁传自造候选。不可用时暂停相关角色，继续独立工作。
- 方案前审、双盲和视觉审查优先跨家族。已启用正式契约时按交付手册核对 M 级补审条件。无法跨家族时，仅用户明确授权或 `temporary.allowSameFamilyReview=true` 允许同家族独立审查并披露缺口。保留 L 双盲和读图要求。
- `delegate_task.target` 必传结构化 JSON 对象（`providerInstanceId`、`model`、`options`），禁传 `null` 或字符串化。非瞬时任务用 `mode: "async"`，禁用 `mode: "wait"`（仅等 45 秒）。
- 压缩后首次 `delegate_task` 前核对 `task`、`role`、`isolation`、`mode`、`clientRequestId`、结构化 `target` 和 `target.options`。参数或选项首次报错重读工具 schema 或 `orchestrator_capabilities`，禁猜键名。
- 普通只读调研照常预检。禁止任何磁盘写入时用 `-ReadOnly` / `--read-only` 零写入检测既有索引，与 `--sync` 互斥。
- 主会话与子任务命令须非交互且有退出边界。批量先验证 1 项。同一问题连续同类失败 2 次或 A-B 循环时熔断相关操作，报告尝试、报错、原因和待决项。确认卡死才按[重启规则](./references/task-templates.md#卡死诊断与剪枝重启-sop)取消并收紧范围。
- 简报写明目标、范围、已核实前提、验收要求和 `CodeGraph:` 状态。子任务无父会话上下文，附上[短回报约定](./references/task-templates.md#子任务短回报)。桌面应用、硬件和共享浏览器只允许一位操作者。
- 子任务首行选一项，`DONE` 已完成、`DONE_WITH_CONCERNS` 已完成但有风险、`NEEDS_CONTEXT` 缺前提、`BLOCKED` 无法继续。随后只列结果、证据和缺口。审查完成不代表交付通过。

| 解析角色 | T3 role | 分工 |
| --- | --- | --- |
| `builder` | `implementation` | 按范围实施并验证。疑难编码用 `hard_coding`。 |
| `researcher` | `research` | 只读探索、长日志或联网。 |
| `logic_reviewer` | `research` | 只读深审源码、协议与边界。 |
| `logic_reviewer` / `global_reviewer` | `review` | 分别核对逻辑与全局规格。 |
| `designer` / `visual_reviewer` | `design` | 只读，仅原型模式的 designer 可写指定样板。 |

## 按需协作

### 1. 探索与方案

- 目标清楚时直接实施。派发前按本轮目标、工作树、输入和职责核对缺口。已有有效答案就引用，仍在途就等回执，只委派影响决策的未解问题。相同冻结版本已按要求审完、结论仍有效且验证通过时沿用回执，不能用调研或自检抵独立审查。详见[委派与验证去重](./references/task-templates.md#委派与验证去重)。
- CodeGraph 就绪时先用 `codegraph_explore` 或 CLI，合查相关符号、直接调用方和测试。同一上下文沿用有效的源码片段和调用关系，缺失、截断、过期或矛盾时定向补读。交接附[源码定位依据](./references/task-templates.md#源码定位依据)，关键结论附 `file:line` 或图谱证据，假设标待证。审查者独立读取关键源码。
- 项目已启用[项目知识复用](./references/insights.md#按需共享项目知识)且需要重查验证命令、夹具或历史约束时，主会话按来源和用途定向查找。核对当前依据后再用，缺失或过期就查源码。审查者不读笔记。
- 考虑拆分时先按[独立验收与并行收益](./references/task-templates.md#独立验收与并行收益)核对前置产物、写入归属和验证资源。只把已就绪、能独立验证且预计缩短总耗时的切片放在同一波。实施拆分不改变审查级别。
- 并行 ≥2 路互补或诊断型调研、高风险纯只读评估默认跨家族。广度/联网用 `researcher`，源码与边界用 `logic_reviewer` 的 `plan_critique` 或 `plan_critique_high_risk`，均用 `role: "research"`。同质机械分片可同模型。
- 高风险方案、跨核心模块联动、公共接口/Schema 变更、并发状态机、鉴权、多工作树契约或用户要求时，实施前只做一轮独立[方案审查](./references/task-templates.md#2-方案前置对抗审查--logic_reviewer)。核对实际作者与审查者跨家族。破坏性操作、重大接口变更或实质路线分歧先确认。

### 2. 实施与验证

- 同一门禁指定一位执行者。主会话核对最近一次执行的证据，只补跑缺失或失效项。局部修复合并同因发现，验证后按影响范围一次复审，保留指定人数、档位和独立性。
- 默认 `shared` 串行，单路或有依赖禁开 `worktree`。仅 2–3 路无冲突并发且收益覆盖重建与内存成本时用 `worktree`，重构建串行优先、最多 2 路。合回与回收见[任务模板](./references/task-templates.md)。
- 用[原子实施简报](./references/task-templates.md#3-原子实施--builder)只传本切片需要的依据。主会话直接实施也将已采纳的前审风险写入验收项，保留触发步骤、可观察结果和验证方法。交付前由实施者在当前上下文[自检](./references/task-templates.md#交付前自检)范围、失败路径和回归有效性。终审前逐项核对回归证据，缺项先补验。
- 隔离环境、重复初始化或已知夹具故障时，按[测试环境与夹具复用](./references/task-templates.md#测试环境与夹具复用)先核实邻近用例和环境前提。复用构造方法，每例独立初始化。区分准备失败与业务断言失败。
- 批量核对改动点、直接调用方与回归入口，证据足够就实施。按影响运行适用的 build、typecheck、lint 和测试。追加重型检查前先明确未覆盖的风险，核实当前目录的工具和配置，缺失时不要自行拼装替代命令。按[验证复用条件](./references/task-templates.md#验证复用条件)核实同轮证据，合并后验证组合结果，未通过的门禁如实说明。
- [首次失败](./references/task-templates.md#首次失败与定向修复)先找第一个失败位置，确认是否执行到目标断言。针对可核实的原因调整一项条件再验证，保留原始失败和熔断计数。
- 常规 M 先用最多 3 次批量只读调用核对 diff、直接调用方与回归，证据不足继续定向查证。仅用户明确要求常规 M 低成本审查且已有针对性回归时选 `routine_review`，保留独立单审，正式契约除外。L 两路各推演一个可证伪的反例，逻辑侧追踪状态变化，全局侧核对消费者实际看到的结果。按[角色焦点](./references/task-templates.md#5-角色焦点)写入简报。
- 预计需要复审时，在首审冻结点保留[快照与改动依据](./references/task-templates.md#增量验证与复审)，将快照标识随简报发出并在回执中核对。多路审查或重复整理开销较大时，主会话可一次生成[共用审查材料](./references/task-templates.md#共用审查材料)（`node <skill>/scripts/review-brief.mjs --digest` 或 `<facts.json>`），保存基线加 `--save-review`。按需在执行门禁时[采集验证回执](./references/task-templates.md#采集验证回执)。
- 验证通过后按上表派发[共用简报](./references/task-templates.md#4-代码审查共用简报)与本路焦点。读未提交改动时用 `shared`，冻结工作树。双盲两路独立读取相同规格和原始 diff，覆盖暂存、未暂存和新增文件，不传实施自评或彼此结论。仅用户明确要求时串行终审。

### 3. 修复与交付

- P0/P1 写清位置、触发、影响和证据。主会话在独立审查结束后[核实并复现](./references/task-templates.md#审查发现的复现与回归)，证据不足标待证。仅 P0/P1 触发修复与复审，纯 P2 记录即可。合并同因发现，范围内直接修复或交给 builder。按[增量验证与复审](./references/task-templates.md#增量验证与复审)核对两轮差异和调用方，重跑相关验证；首轮 L 双盲已排跨模块风险且仅单文件局部微调时，复审可降为单路 `logic_reviewer`，边界不明时完整复审并保持独立性。同里程碑复审超 2 轮仍冒新 P1 先全边界自检再合批修。普通修复无需登记额度或逐轮请示。无进展时熔断。
- 交付时说明结果、验证与未决风险。跨会话先用简短交接摘要。只有确需持久化、跨会话资源控制或明确要求正式签收时，按[可选工具说明](./references/task-templates.md#可选工具)选择对应能力。

## Category 与领域检查

Category 只补充领域检查，不改变角色或 S/M/L。仅在需要时读下列对应小节，摘取相关问题写进简报，组合去重，无需创建运行记录。

- [`wasm-native`](./references/insights.md#wasm-native) 与 [`concurrency`](./references/insights.md#concurrency) 可合查 ABI、取消和资源释放。
- [`architecture`](./references/insights.md#architecture) 追踪下游调用方，[`quick`](./references/insights.md#quick) 核对范围与回归。
- [`frontend`](./references/insights.md#frontend) 检查布局和交互，[`graphics-3d`](./references/insights.md#graphics-3d) 检查版本与机位。Three.js 等任务点名 `threejsresources` MCP。
- [`visual-review`](./references/insights.md#visual-review) 核对实拍来源和时效，按下节验收。

## UI 定调与交付

按需查[UI 手册](./references/ui-playbook.md)。局部样式由主会话处理。新视觉、重大改版交 designer，只有它按需加载重型 UI 技能。从零建站和核心页面先定稿可渲染样板，实拍桌面 1440px、手机 390px 再交付工程化。

阶段 B 对新站、重大改版和重要 3D 成片派独立 visual_reviewer，实读对应版本新鲜实拍。UI 至少双端，3D 覆盖全机位。不能读图、来源缺失或陈旧（`STALE`）立即拒收并报告未完成，禁止源码推断。审图与实施同家族时主会话对照定稿图复核。
