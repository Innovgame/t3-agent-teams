---
name: agent-teams
description: >-
  Use when a top-level T3 Code project or Scratch session needs scoped
  implementation, isolated research or planning, UI direction, or substantial
  code review. Skip simple Q&A, quick lookups, trivial edits, and delegated children.
---

# T3 Code 多智能体编排

用户指定的分工、范围与交付条件优先。子 Agent 跳过编排，直接完成任务并回报验证结果，禁止嵌套委派。摘要和任务输出沿用用户当前语言。

## 主会话铁律（红线）

1. **全局写边界**：Neon / Claude 直改所有仓库文件（源码、文档、SVG、评测、配置与脚本）仅限 ≤3 行定点修复，超出必派 `builder`，禁止自免。Codex 顶层可直接单线实施，并行仍派 `builder`。
2. **委派前预检**：首次委派前必跑 `orchestrator_capabilities`、`resolve-models`、`ensure-codegraph`，只读/脏仓不免；M/L 审前冻结工作树跑 `--sync`。用户明确禁写盘时改用下述只读预检。
3. **只用 T3**：每次委派、审查、复查或修复都新建 `delegate_task`；禁用 `invoke_subagent`、`swarm`、`t3_thread_send` 续接旧线程或替代委派。
4. **异步派发即收手**：同波次并行任务在同一回合一次发完，立即结束回合等系统唤醒。禁止主动轮询 `task_status` 或用 `sleep`、定时器监控；仅按唤醒通知的明确要求调用 `task_status` 读结果。
5. **防 Context Rot**：完成可独立提交的里程碑或上下文逼近 ~200K tokens，主动建议 `/compact` 或开新线程。多次压缩或近 ~400K 时优先带结构化摘要（已完成项、未决问题、关键路径、下一委派边界）切新线程。
6. **实拍隔离**：验收/评估 UI、3D 禁用历史图。当前工作树新构建或直连 dev server 现拍至独立临时目录，标注 HEAD SHA、工作树状态、来源；禁写回 `bench-output/`、`assets/`。

## 默认角色

| 角色 | `target.providerInstanceId` | `target.model` | `target.options` | 职责 |
| --- | --- | --- | --- | --- |
| `orchestrator` · 主编排、UI 定调与仲裁 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` | 提炼验收标准与简报，集成改动并核实发现。 |
| `builder` · 原子实施者 | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"high"}`（默认），`hard_coding` 为 `xhigh` | 按已厘清的简报写代码、定向修复并运行确定性门禁。 |
| `researcher` · 只读调研与方案思考者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}`（默认），`deep` 为 `xhigh` | 全新上下文、只读。用 CodeGraph 厘清问题和接口边界，为符号、接口及依赖提供代码证据。 |
| `logic_reviewer` · 深度逻辑与方案审查者 | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"xhigh"}`（默认），`plan_critique` 为 `high`，`plan_critique_high_risk` 为 `xhigh`，`code_review_max` 为 `max` | 全新上下文、只读。核查方案前提、调用方及代码中的逻辑、边界、竞态、安全、性能与测试缺口。 |
| `global_reviewer` · 全局审查者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}`（默认），`deep` 为 `xhigh` | 全新上下文、只读。核查规格偏移、跨模块契约、架构一致性及 UI 和文档同步。 |

- 默认 `designer` 同 `researcher`，`visual_reviewer` 同 `builder` 基础档，均支持 `deep`（`xhigh`）。
- 疑难编码用 `builder` 的 `modes.hard_coding`。

## T3 Code 委派协议

- 长任务按[断点手册](./references/checkpoints.md)启用 `--runtime`，实施前冻结契约、交付前检查。

- 每波重跑 `resolve-models`，暂停 `blocked` 角色。无法跨家族时，仅用户授权或 `temporary.allowSameFamilyReview=true` 可同家族独立审查，披露缺口，保留双盲与读图门禁。按[运行时解析与容错细则](./references/task-templates.md#运行时解析与容错细则)预检。用户当轮指定优先，配置非法即停；需批准的覆写先确认，仅按 `trustedFallbacks` 兜底。
- 压缩后首次 `delegate_task` 前核对 `task`、`role`、`isolation`、`mode`、`clientRequestId`、结构化 `target` 及各 provider 的 `target.options`。参数或选项首次报错即重读工具 schema 或 `orchestrator_capabilities`，禁猜键名。
- 按表选 `role`。子 Agent 不继承对话，按[模板](./references/task-templates.md)写自包含 `task`，附证据或精确引用，必填 `CodeGraph:`。
- `delegate_task.target` 必传结构化 JSON 对象（`providerInstanceId`、`model`、`options`），禁传 `null` 或字符串化 JSON。非瞬时任务用 `mode: "async"`，禁用 `mode: "wait"`（仅等 45 秒）。
- 普通只读调研照常执行 `ensure-codegraph`。用户明确禁止任何磁盘写入时传 `-ReadOnly` / `--read-only`，零写入检测既有索引，与 `--sync` 互斥。

| 解析角色 | `role` | 权限 |
| --- | --- | --- |
| `builder` | `implementation` | 只写简报限定文件 |
| `researcher` | `research` | 只读探索、广度调研、长日志、联网 |
| `logic_reviewer` | `research` | 只读深审源码、协议与边界 |
| `logic_reviewer` / `global_reviewer` | `review` | 只读 |
| `designer` / `visual_reviewer` | `design` | 只读；仅原型模式的 `designer` 可在限定路径写样板与 Token CSS |

- 读未提交改动的审查者、调研者和 UI 顾问必须用 `isolation: "shared"`，主会话全程冻结工作树。`worktree` 仅含提交基线。独占外部环境按任务模板指定唯一执行者，其余角色只读快照。
- 静态审查限定简报内本地证据，隔离全局或第三方 `code-review` 等外部技能。批量只读，按预算收口，禁冗余网搜、外部 PR 查询和重型 shell 实验。
- Three.js / R3F / WebGL / WebGPU / TSL 项目按上述运行时细则在简报点名 `threejsresources` MCP，按当前版本核验；静态审查允许只读调用。
- 主会话和子任务的命令均须非交互且有退出边界。批量先验证 1 项再展开。同一工具、命令、门禁或批量操作连续同类失败 2 次，或 A-B 反复修改，立即熔断，回报尝试、精确报错、根因假设与待决项。
- 仅用户提示卡住或明显超时才按[剪枝重启 SOP](./references/task-templates.md#卡死诊断与剪枝重启-sop)单次诊断。有进展则继续等；确认停滞或发散即 `task_cancel`，收紧范围重派，禁用 `t3_thread_interrupt`。

## 五项上下文防衰减机制

### 1. 探索、思考与实施分开

- **明确且局部**：直接写简报，派 `builder` 默认档，疑难用 `modes.hard_coding`。
- 单路常规探索、广度、长日志或联网调研派只读 `researcher`（`shared`）。需求未明、复杂权衡或跨模块深层根因用 `modes.deep`，厘清接口和下游调用方。
- 并行 ≥2 路互补或诊断型调研、高风险纯只读评估默认跨家族。广度/联网走 `researcher`，源码/协议/逻辑边界深审复用已解析的跨家族 `logic_reviewer`，以 `role: "research"` 派发（常规 `plan_critique`，深度 `plan_critique_high_risk`）。同质机械分片可同模型并行。推演方案仍须核对实际作者与前置审查者跨家族。
- **CodeGraph 优先**：就绪先用 MCP `codegraph_explore`；宿主未加载时直接用只读 CLI `codegraph explore / node / callers / impact / affected`。调研或审查前可附核心符号的 callers / impact。确实不可用才定向检索读文件。
- **代码与画面证据**：每个符号、接口和依赖引用已读 `file:line` 或已核实的 CodeGraph 输出。假设标 `待证` 并附取证位置，不作为事实传给实施者。对比画面须核对实拍版本、时间与来源。

**方案前置对抗审**（独立于实施后审查）：命中任一条件即启用。

- 深度调研推演的复杂或高风险方案、跨 ≥2 核心模块、公共 API/协议/Schema、并发状态机、鉴权安全、多路 `worktree` 切片契约或用户要求审方案。未命中时，局部 S、常规单模块 M 和纯只读结论默认跳过。
- 新建只读 `review` / `shared`，预算 6–10 次调用，核伪前提、边界、竞态、遗漏调用方与过度设计。用 `logic_reviewer.modes.plan_critique`，核心并发、安全或大型重构用 `modes.plan_critique_high_risk`。
- 核对实际方案作者（自拟为主会话）与实际目标（含兜底）的家族。同家族改派跨家族 `global_reviewer`，上述高风险用 `modes.deep`；仍无法覆盖则报告缺口。
- 主会话逐条核验并原地修订，最多 1 轮，禁止二审。无论是否审方案，破坏性改动、公共 API/Schema 变更、重型依赖或实质路线分歧均须在实施前用 3–5 行核心结论向用户确认方向。

### 2. 原子切片与限流

- 大任务拆成独立可验收切片，简报限定读写路径、硬约束和门禁。默认 `shared` 串行，单路或有依赖禁开 `worktree`。
- 仅 2–3 路无冲突写入确需并发、提交基线及依赖产物就绪且收益覆盖检出、重建和内存成本时用 `worktree`，重构建默认串行、最多 2 路。门禁通过后本地原子提交，报路径、分支、SHA，禁 push。主会话按依赖合回，遵守写边界，按[模板](./references/task-templates.md)验证、审计并确认回收。
- 源码语义、接口契约、范围或编译/类型诊断与简报前提冲突，立即停手回报冲突及行号或诊断，禁猜测绕过。仅行号或空行偏移且同文件内能唯一定位时继续，注明实际行号。

### 3. 确定性门禁先行

实施者交付前跑通适用的 `build`、`typecheck`、`lint`、`test`；前提冲突或阻塞可首次失败即回报。主会话集成获准改动并重新验证组合结果，通过后才派实施后代码审查。单独只读审查继续审原快照，附已有门禁失败。

### 4. 实施后分级代码审查

按下表路由。每位审查者预算 10–15 次调用，接收相同规格或验收标准、核心路径清单与固定原始 `git diff`。标明基线和待审快照，覆盖已暂存、未暂存及交付新文件，排除无关生成物、大快照或样本、锁文件与 `node_modules`。盲审不传实施日志或他人结论。

### 5. 实施任务的 P0/P1 修复

仅限已核实的 P0/P1。主会话可直接做 ≤3 行定点修复，其余新派 `builder`，只传问题、精确行号与验证命令，疑难用 `modes.hard_coding`。总上限 1 轮自动修复，重跑门禁后最多 1 轮增量复审。单独审查禁止自动修改，争议附证据和影响交用户。

## S / M / L 审查路由

按实际影响定级。跨 ≥2 个包或核心模块、合并多路并行切片/Wave、改公共 API/协议/配置/契约/生成器、安全敏感/脱敏或鉴权边界、核心架构、复杂重构或用户要求全面审查，任一命中强制 L，禁止降级。

| 级别 | 场景 | 方式 |
| --- | --- | --- |
| **S** | 单文件小修、微小局部调整 | 主会话核对 diff 和验证结果，不派代码审查者。 |
| **M** | 单包/单模块常规功能、多文件局部改动或中等缺陷修复 | `logic_reviewer` 默认档只读单审，跨家族主会话核验 diff。实际实施者（主会话或 `builder`）、`logic_reviewer` 与主会话三者同家族时，并行补 `global_reviewer` 盲审。 |
| **L** | 上述任一强制场景 | `logic_reviewer` 与 `global_reviewer` 并行双盲审。前者高风险核心并发/安全用 `modes.code_review_max`，后者高风险核心架构/并发/安全或复杂重构用 `modes.deep`，其余默认。 |

- M/L 按实际主会话、实际生效目标和兜底核对。双盲审查者默认跨家族，覆盖主会话以外的家族；做不到则向用户报告缺口。先发完两份独立任务，按唤醒收集。
- 主会话按[仲裁细则](./references/task-templates.md#主会话仲裁细则--默认-gemini-4-neon-high)去重分级，优先核实双方独立指出的同一 P0/P1，独立核验单方证据，过滤主观偏好。
- 仅用户明确要求串行终审时，在 `logic_reviewer` 后新建 `global_reviewer` 复审（高风险同上）。先读原始规格与 diff 并独立记录，再读首审意见，分别输出逐条核验和独立遗漏。

## UI 定调与交付

按[UI 编排手册](./references/ui-playbook.md#1-多页建站推荐编排节奏prototype-first-golden-page)分流。局部样式、交互态补齐、沿用锁定 Token 或定稿样板页由主会话定调，交 `builder` 实施。

- **阶段 A**：新视觉方向、重型 UI 技能或重大改版派 `designer`（`design` / `shared`），仅其按需加载 `design-taste-frontend` / `ui-ux-pro-max`。常规改版只读输出风格锚点、每屏主体、量化排版与反 AI 模板禁令。
- **Golden Page First**：从零建站、Golden Page 或核心视觉页优先在限定路径做可渲染原型和 Token CSS，桌面 `1440px`、手机 `390px` 截图定稿后交工程化。多页先串行落地并验收样板页与 Token，扩展页沿用冻结成果，不重跑 `designer`。
- **阶段 B**：从零建站、Golden Page、重大改版及重要 3D/光追成片打光与材质验收，实施且门禁通过后默认派独立只读 `visual_reviewer`（`design` / `shared`）；常规改版按需。两阶段多页系统或深度改版用 `modes.deep`。
- 实读对应版本新鲜实拍：UI 至少双端，3D 覆盖全机位。不能读图、来源缺失或陈旧（`STALE`）立即拒收并报告未完成，禁止源码推断。核对实际定调与审图跨家族，优先三家族错开；不合格按序核对可信兜底，用尽按同家族例外处理，未获授权时报告缺口请用户授权。审图与实施同家族时主会话对照定稿图复核。
- 按[交付清单](./references/ui-playbook.md#3-ui-交付验收清单)检查原型还原、首屏锚点、双端布局、长文案、真实交互态和 `prefers-reduced-motion`。明显模板感、层级失衡、光影材质走形或偏离定稿可判 P1，独立 1 轮视觉精修与复截复核，不占代码修复额度。
