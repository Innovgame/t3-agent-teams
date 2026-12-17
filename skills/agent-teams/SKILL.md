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

1. **全局写边界**：S 由主会话直接实施。M/L 通常交给 `builder`，Codex 可单线实施，分片并行仍派 `builder`。保留无关改动。
2. **按需预检**：不委派就跳过委派预检。首次委派前调用 `orchestrator_capabilities`、`resolve-models`，代码仓执行 `ensure-codegraph`。M/L 审前冻结工作树跑 `--sync`，禁写时仅只读检测。
3. **只用 T3**：每次委派或复审新建 `delegate_task`。禁用 `invoke_subagent`、`swarm`、`t3_thread_send` 替代。
4. **异步派发**：同波次并行任务在同一回合一次发完，结束回合等宿主唤醒。禁止主动轮询 `task_status` 或定时监控。
5. **防 Context Rot**：里程碑或接近 ~200K 时建议 `/compact`。多次压缩或接近 ~400K 时优先带结构化摘要开新线程，交接已完成项、证据、未决事项与下一步。
6. **实拍隔离**：验收 UI、3D 禁用历史图。当前工作树新构建或直连 dev server 现拍到独立临时目录，注明 HEAD SHA、工作树状态和来源，禁写回 `bench-output/`、`assets/`。

## S / M / L 审查路由

| 级别 | 场景 | 默认流程 |
| --- | --- | --- |
| **S** | 低风险局部小修 | 主会话直接改、跑针对性验证、核对 diff，无需委派。 |
| **M** | 单包或单模块常规功能、局部多文件修改 | 实施和验证后，派一位独立只读 `logic_reviewer`，主会话核验 diff。已授权全 Astra 时仍单审。 |
| **L** | 跨 ≥2 个包或核心模块、合并并行切片、公共 API、协议、配置、契约、生成器、安全/脱敏/鉴权、核心架构、复杂重构或用户要求全面审查 | 按需调研与方案前审，实施验证后 `logic_reviewer` 与 `global_reviewer` 并行双盲审。 |

命中 L 就按 L，不能用改动行数或 Category 降级。单独审查只读，直接审原快照，注明已有门禁失败。只加载当前步骤需要的参考章节。

## T3 Code 委派协议

- 按[模型与审批规则](./references/task-templates.md#运行时解析与容错细则)核对可用性。每波重跑 `resolve-models`，保留临时禁用和全 Astra 设置。项目覆盖先获批准，只按 `trustedFallbacks` 兜底。不可用时暂停相关角色，继续独立工作。
- 方案前审、双盲和视觉审查优先跨家族。已启用正式契约时按交付手册核对 M 级补审条件。无法跨家族时，仅用户明确授权或 `temporary.allowSameFamilyReview=true` 允许同家族独立审查并披露缺口。保留 L 双盲和读图要求。
- `delegate_task.target` 必传结构化 JSON 对象（`providerInstanceId`、`model`、`options`），禁传 `null` 或字符串化。非瞬时任务用 `mode: "async"`，禁用 `mode: "wait"`（仅等 45 秒）。
- 压缩后首次 `delegate_task` 前核对 `task`、`role`、`isolation`、`mode`、`clientRequestId`、结构化 `target` 和 `target.options`。参数或选项首次报错重读工具 schema 或 `orchestrator_capabilities`，禁猜键名。
- 普通只读调研照常预检。禁止任何磁盘写入时用 `-ReadOnly` / `--read-only` 零写入检测既有索引，与 `--sync` 互斥。
- 主会话与子任务命令须非交互且有退出边界。批量先验证 1 项。同一问题连续同类失败 2 次或 A-B 循环时熔断相关操作，报告尝试、报错、原因和待决项。确认卡死才按[重启规则](./references/task-templates.md#卡死诊断与剪枝重启-sop)取消并收紧范围。
- 简报只写目标、范围、已核实前提、验收要求和 `CodeGraph:` 状态。子任务无父会话上下文。用短文本回报改动或发现、验证命令与结果、剩余风险。桌面应用、硬件和共享浏览器只允许一位操作者。

| 解析角色 | T3 role | 分工 |
| --- | --- | --- |
| `builder` | `implementation` | 按范围实施并验证。疑难编码用 `hard_coding`。 |
| `researcher` | `research` | 只读探索、长日志或联网。 |
| `logic_reviewer` | `research` | 只读深审源码、协议与边界。 |
| `logic_reviewer` / `global_reviewer` | `review` | 分别核对逻辑与全局规格。 |
| `designer` / `visual_reviewer` | `design` | 只读，仅原型模式的 designer 可写指定样板。 |

## 按需协作

### 1. 探索与方案

- 目标清楚时直接实施。复杂权衡、陌生接口、长日志再派调研。CodeGraph 就绪时先用 `codegraph_explore` 或 CLI，未覆盖再定向读源码。关键结论附 `file:line` 或图谱证据，假设标待证。
- 并行 ≥2 路互补或诊断型调研、高风险纯只读评估默认跨家族。广度/联网用 `researcher`，源码与边界用 `logic_reviewer` 的 `plan_critique` 或 `plan_critique_high_risk`，均用 `role: "research"`。同质机械分片可同模型。
- 高风险方案、跨核心模块、公共接口/Schema、并发状态机、鉴权、多工作树契约或用户要求时，实施前只做一轮独立[方案审查](./references/task-templates.md#2-方案前置对抗审查--codex-gpt-63-astra默认-high--核心高风险-xhigh)。核对实际作者与审查者跨家族。破坏性操作、重大接口变更或实质路线分歧先确认。

### 2. 实施与验证

- 默认 `shared` 串行，单路或有依赖禁开 `worktree`。仅 2–3 路无冲突并发且收益覆盖重建与内存成本时用 `worktree`，重构建串行优先、最多 2 路。合回与回收见[任务模板](./references/task-templates.md)。
- 按影响运行适用的 build、typecheck、lint 和测试。合并改动后验证组合结果。失败先定位，未通过的门禁如实说明。
- 验证通过后按上表审查。读未提交改动时用 `shared`，冻结工作树。双盲两路独立读取相同规格和原始 diff，覆盖暂存、未暂存和新增文件，不传实施自评或彼此结论。仅用户明确要求时串行终审。

### 3. 修复与交付

- P0/P1 写清位置、触发、影响和证据。证据不足标待证。主会话核实后合并同因发现，范围内直接修复或交给 builder，重跑相关验证。按回归风险增量复审，保持独立性。普通修复无需登记额度或逐轮请示。无进展时熔断，P2 记录即可。
- 交付时说明结果、验证与未决风险。跨会话先用简短交接摘要。只有确需持久化、跨会话资源控制或明确要求正式签收时，按[可选工具说明](./references/task-templates.md#可选工具)选择对应能力。

## Category 与领域检查

Category 只补充领域检查，不改变角色或 S/M/L。按需从[检查清单](./references/insights.md#领域评审清单)摘取相关问题写进简报，可组合去重，无需创建运行记录。

- `wasm-native` 核对编译参数、ABI、内存所有权，`concurrency` 核对交错、取消和资源释放。
- `architecture` 核对公共契约与下游调用方，`quick` 核对影响范围和针对性回归。
- `frontend` 看样式、双端布局和交互态，`graphics-3d` 核对版本、机位与光照，Three.js 等任务在简报点名 `threejsresources` MCP。
- `visual-review` 核对实拍来源和时效，按下节验收。

## UI 定调与交付

按需查[UI 手册](./references/ui-playbook.md)。局部样式由主会话处理。新视觉、重大改版交 designer，只有它按需加载重型 UI 技能。从零建站和核心页面先定稿可渲染样板，实拍桌面 1440px、手机 390px 再交付工程化。

阶段 B 对新站、重大改版和重要 3D 成片派独立 visual_reviewer，实读对应版本新鲜实拍。UI 至少双端，3D 覆盖全机位。不能读图、来源缺失或陈旧（`STALE`）立即拒收并报告未完成，禁止源码推断。审图与实施同家族时主会话对照定稿图复核。
