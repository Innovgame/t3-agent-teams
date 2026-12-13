---
name: agent-teams
description: >-
  Use when a top-level T3 Code project or Scratch session needs scoped
  implementation, isolated research or planning, UI direction, or substantial
  code review. Skip simple Q&A, quick lookups, trivial edits, and delegated children.
---

# T3 Code 多智能体编排

适用于 T3 Code 顶层项目和 Scratch 会话。用户明确指定的分工、范围与交付条件优先。若你是被委派的子 Agent，直接完成收到的任务并回报验证结果，跳过本编排流程，禁止嵌套委派。

面向用户的摘要和任务输出使用用户当前的对话语言。

## 默认角色

| 角色 | `target.providerInstanceId` | `target.model` | `target.options` | 职责 |
| --- | --- | --- | --- | --- |
| `orchestrator` · 主编排、UI 定调与仲裁 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` | 汇总对话、探索结论和参考图，提炼验收标准和任务简报，集成改动并核实审查发现。 |
| `builder` · 原子实施者 | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"high"}`（默认），`hard_coding` 为 `xhigh` | 按已厘清的简报写代码、定向修复并运行确定性门禁。 |
| `researcher` · 只读调研与方案思考者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}`（默认），`deep` 为 `xhigh` | 全新上下文、只读。用 CodeGraph 厘清问题和接口边界，为符号、接口及依赖提供代码证据。 |
| `logic_reviewer` · 深度逻辑与方案审查者 | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"xhigh"}`（默认），`plan_critique` 为 `high`，`plan_critique_high_risk` 为 `xhigh`，`code_review_max` 为 `max` | 全新上下文、只读。核查方案前提、调用方及代码中的逻辑、边界、竞态、安全、性能与测试缺口。 |
| `global_reviewer` · 全局审查者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}`（默认），`deep` 为 `xhigh` | 全新上下文、只读。核查规格偏移、跨模块契约、架构一致性及 UI 和文档同步。 |

上表为 Layer 0 默认值。`designer` 默认 `antigravity` / `gemini-4-neon`，`thought_level` 为 `high`，`deep` 为 `xhigh`。`visual_reviewer` 默认 `codex` / `gpt-6.3-astra`，`reasoningEffort` 为 `high`，`deep` 为 `xhigh`。Neon 与 Claude 主会话用已解析的 `builder` 委派实施。Codex 主会话可直接完成单线实施，并行模块仍用 `builder`。复杂并发、分布式竞态和复杂底层算法等疑难编码用 `modes.hard_coding`。

## T3 Code 委派协议

- **首次委派前解析目标。** 每个线程先调用一次 `orchestrator_capabilities`，并用 [resolve-models.ps1](./scripts/resolve-models.ps1)（macOS/Linux 用 [resolve-models.sh](./scripts/resolve-models.sh)）传入目标仓路径（`-RepoPath` / `--repo`）与 `-Json` / `--json`，读取 `~/.t3/agent-teams.json`（可用 `T3_AGENT_TEAMS_CONFIG` 改路径）和项目覆写。用户当轮明确指定的模型优先，从解析结果中取角色的 `providerInstanceId`、`model` 和 `options` 构造 `target`，覆盖本技能及模板默认值，并按场景用展开的 `modes` 作为 `target.options`（未定义时用角色 `options`）。配置非法时中止并报错；`project` / `local` 覆写标记 `approval=required`（JSON 为 `approvalRequired: true`），经用户明确确认才可执行。按能力核对 provider、model 和选项。目标不可用时告知用户，仅按解析结果的 `trustedFallbacks` 顺延，直接使用该目标已展开的 `modes` 或基础 `options`，并报告实际目标，其余情况停下请用户授权。`orchestrator` 只提示顶层选型，当前会话模型由用户控制。
- **首次委派前强制 CodeGraph 预检。** 只要目标目录是代码仓库，首次调用 `delegate_task` 前（无论调研、架构评估、实施还是审查）均须运行本技能自带的 [ensure-codegraph.ps1](./scripts/ensure-codegraph.ps1)（macOS/Linux 用 [ensure-codegraph.sh](./scripts/ensure-codegraph.sh)，均支持传目标仓路径）。脚本先写入本地 `git info/exclude` 再非交互 `init`，**不污染 `git status` / `git diff`、Git hooks 与工作树**；**禁止以“纯只读评估 / 工作树有未提交改动”为由跳过**（仅用户明确禁止、无写权限或非代码目录除外）。派发 M/L 级审查前，在保持工作树代码不变的前提下再执行一次 `-Sync` / `--sync`，并将预检结果填入模板必填 `CodeGraph:` 字段。
- 用 T3 Code 的 `delegate_task` 委派，禁止使用 Antigravity 的 `invoke_subagent` 或 `swarm`。每次审查、复查或定向修复都新建一次 `delegate_task`，禁止用 `t3_thread_send` 续接旧工作线程。
- **异步唤醒与卡死诊断（不主动轮询）。** 使用异步委派并按工具返回唤醒继续，禁止轮询 `task_status` 或用 `sleep`、定时器监控；并行盲审时先发出两个独立任务再按唤醒收集结果。仅在用户提示卡住或明显超时时，主会话用单次 `t3_thread_read(..., view: "activity", limit: 6)` 诊断：仍在推进则如实回报并继续等；确认停滞在 `Provider retry`、反复调用工具无进展或任务发散时，立即用 `task_cancel` 结束旧任务（禁用 `t3_thread_interrupt` 和 `t3_thread_send`），按[剪枝重启 SOP](./references/task-templates.md#卡死诊断与剪枝重启-sop)压缩失败原因、收紧范围并重跑。
- **子任务防挂起与自熔断。** 在每份简报中要求命令非交互且有退出边界（如 `git --no-pager`，禁止无超时的阻塞式 watch/dev server）。同一命令或同类门禁连续失败 **2 次**，或陷入 A-B 来回修改时，立即停手并回报已尝试方案、精确报错、根因假设及需主会话决策项。
- 设置 `delegate_task` 的 `role`。`builder` → `implementation`，`researcher` → `research`，`logic_reviewer` / `global_reviewer` → `review`，`designer` / `visual_reviewer` → `design`。调研、审查与常规设计规范保持只读；仅 Golden Page / 核心视觉原型模式允许 `designer` 在限定原型路径写入样板与 Token CSS。
- 子 Agent 不继承父会话对话。`task` 必须自包含，按角色提供所需证据或精确引用。审查者、调研者和只读设计规范任务明确要求只读。涉及 Three.js / React Three Fiber / WebGL / WebGPU / TSL 项目时，在简报中显式点名调用已安装的 `threejsresources` MCP（含 Lazy 延迟加载工具：`threejs_search_guides`、`threejs_get_guide`、`threejs_get_code_snippet`、`threejs_convert_glsl_to_tsl`），按当前版本查证，禁凭旧记忆写 API 或 TSL。委派时按阶段选用 [任务与审查模板](./references/task-templates.md) 或 [UI 编排手册](./references/ui-playbook.md)。
- 任何读取未提交工作树改动的只读审查者、调研者或 UI 顾问都必须用 `isolation: "shared"`。主会话在读取期间保持工作树不变。`worktree` 从提交基线创建，无法读取这些未提交改动。
- 静态代码审查仅核查简报指定的本地证据，忽略本地全局或第三方的 `code-review` 等外部审查技能。批量执行只读命令，按预算收口。禁止不必要的网页搜索、外部 PR 查询和重型 shell 实验（核验 Three.js / WebGPU / TSL API 时允许只读调用本机 `threejsresources` MCP）。

## 五项上下文防衰减机制

1. **探索、思考与实施分开。** 按需求清晰度和调研范围选择路径。
   - **明确且局部。** 主会话直接写简报，按 `builder` 默认档位委派，疑难编码用 `modes.hard_coding`。
   - **陌生大仓库或长日志。** 新建只读 `role: "research"`、`isolation: "shared"` 任务，按 `researcher` 默认档位梳理文件地图、根因或扩展点与影响半径。主会话据此写 `builder` 简报。
   - **需求未明、复杂架构权衡或跨模块深层根因。** 新建只读共享调研任务，用 `researcher.modes.deep` 厘清方案与接口边界，将相关下游调用方纳入实施简报。
   - **复杂/高风险方案前置对抗审。** 经深度调研推演的复杂/高风险方案，或涉及跨 ≥2 核心模块、公共 API/协议/Schema、并发状态机、鉴权安全、多路 `worktree` 切片契约，或用户要求审方案时，用全新只读 `review` / `shared` 任务核伪前提、边界、竞态、遗漏调用方与过度设计（6–10 次调用）。用 `logic_reviewer.modes.plan_critique`，核心并发/安全/大型重构用 `modes.plan_critique_high_risk`。按实际方案作者（自拟时为实际主会话）与实际生效目标（含兜底）核对家族。同家族时改用跨家族的 `global_reviewer`（高风险核心并发/安全/大型重构用 `modes.deep`），仍无法覆盖则向用户报告缺口。明确局部 S 级、常规单模块 M 级或纯只读结论未命中其他条件时默认跳过。主会话逐条核验并原地修订（最多 1 轮，禁止二审）。破坏性改动、公共 API/Schema 变更、引入重型依赖或实质路线分歧均须在实施前用 3–5 行核心结论向用户确认方向。
   - **CodeGraph 优先。** 预检就绪时优先用 MCP `codegraph_explore`；若宿主未加载该 MCP 工具（如工具预算截断），直接用只读 CLI `codegraph explore / node / callers / impact / affected`，不得误判为不可用。派发调研或审查前，主会话可对核心改动符号先跑 `codegraph callers / impact` 附进简报。不可用时定向检索并读取文件。
   - **代码与画面证据。** 调研和方案中的每个符号、接口及依赖必须引用实际读过的 `file:line` 或已核实的 CodeGraph 输出。未核实的假设标为 `待证`，附下一步取证位置，禁止作为既定事实传给实施者。凡评估、对比或验收当前版本 UI / 3D 渲染，严禁用仓库历史截图（如 `.gitignore` 忽略的 `bench-output/` 跑分图、README 或文档的 `assets/*` 静态图）冒充现行实拍。须基于当前工作树新鲜构建或直连 dev server，现拍至当轮独立临时目录，标注 `HEAD SHA` 与工作树状态（`clean/dirty`）。
2. **原子切片与限流。** 大任务必须拆成独立可验收的切片。按上述档位委派，每个任务只给压缩简报、精确读写文件清单、硬约束和验证命令。互不冲突的独立模块用 `isolation: "worktree"` 并发派给 2–3 个实施者，上限 3 个；`worktree` 实施者跑通门禁后须在各自 worktree 生成本地原子提交并回报分支与 commit SHA（禁止 push），主会话按依赖顺序合回主工作区（小冲突直接解、大冲突单线串行收口）。单线或存在依赖的改动按顺序用 `shared`。worktree 从提交基线创建，未提交内容不会带入，所需基线缺失时先串行处理依赖。
   - **简报前提冲突立即停手。** 若源码语义、接口契约、改动范围或编译/类型检查报错与简报前提冲突，实施者须立即停手并回报冲突前提与具体行号或诊断（禁止猜测或绕过）。若仅为行号或空行偏移且同一文件内可唯一按内容定位目标，则按实际位置继续执行并在回报中注明真实行号。
3. **实施任务先跑确定性门禁。** 每个实施者交付完成前，须跑通项目适用的 `build`、`typecheck`、`lint` 和 `test`（前提冲突或阻塞回报不受此限，可在首次失败时立即返回）。主会话集成获准的改动，重新验证组合结果。已集成改动的门禁通过后才启动实施后代码审查 Agent。单独的只读审查继续审阅原快照，并将已有构建或其他门禁失败随发现一并回报。
4. **实施后分级代码审查。** 根据下表路由（独立于实施前方案对抗审，不共用其预算与轮次）。主会话提供规格或验收标准、核心改动文件清单（显式排除无关生成物、大体积快照或样本、锁文件和 `node_modules`）、同一份按核心路径生成的原始 `git diff` 及 10–15 次工具调用预算。标明基线和待审快照，覆盖已暂存、未暂存及纳入交付的新文件。盲审期间不传实施日志或另一位审查者的结论。
5. **实施任务的 P0/P1 修复。** 主会话可直接做一至三行的小修。其余已确认的 P0/P1 新建 `builder` 任务，疑难修复用 `modes.hard_coding`，其余用默认档位。只传问题、精确行号与验证命令。重新跑适用门禁后，最多再做一轮增量代码复审。实施后代码审查的总上限为一轮自动修复和一轮增量代码复审。单独的审查始终只读，禁止自动修改文件。仍有争议时将证据和影响交给用户。

## S / M / L 审查路由

| 级别 | 场景 | 方式 |
| --- | --- | --- |
| **S** | 单文件小修、微小局部调整 | 主会话直接核对 diff 与验证结果，无代码审查子 Agent。 |
| **M** | 单包/单模块内的常规功能、多文件局部改动或中等缺陷修复 | 新建 `logic_reviewer` 默认只读审查。主会话在与 `logic_reviewer` 同模型家族内单线直接实施时，并行补 `global_reviewer` 盲审，核对两位实际审查者及主会话的家族，确保两位审查者跨家族且覆盖主会话以外的家族。 |
| **L** | 命中任一即强制 L 级（禁降判为 M）：跨 ≥2 个包/核心模块、合并多路并行切片/Wave、改公共 API/协议/配置/契约/生成器/安全敏感/脱敏或鉴权边界、核心架构、复杂重构或用户要求全面审查 | `logic_reviewer`（高风险核心并发/安全用 `modes.code_review_max`，其余用默认）与 `global_reviewer`（高风险核心架构/并发/安全或复杂重构用 `modes.deep`，其余用默认）各自接收相同规格和 diff，并行双盲审查。核对实际主会话与两位实际审查者家族，确保双盲审查者跨家族。 |

以实际影响定级。M/L 级跨家族覆盖以实际主会话、实际生效目标及兜底结果核对，无法满足时向用户报告覆盖缺口。主会话去重、核实并分级，优先核实双方独立报告的同一 P0/P1，独立核验单方证据，过滤主观偏好。仅用户明确要求串行终审时，在 `logic_reviewer` 后新建 `global_reviewer` 复审（高风险同上用 `modes.deep`）。复审者先读原始规格与 diff 并独立记下发现，再查阅首审意见，分别输出逐条核验和独立遗漏。

## UI 定调与交付

- **UI 任务分流。** 主会话直接处理局部样式、交互态补齐及沿用锁定 Token 或已定稿 Golden Page 的页面，定调后用 `builder` 实施，疑难用 `modes.hard_coding`（Codex 顶层可直接单线实施）。
  **阶段 A · 设计规范或视觉原型。** 新视觉方向、重型 UI 技能或重大改版派 `designer`（`role: "design"`、`isolation: "shared"`；多页系统/深度改版用 `modes.deep`），仅 `designer` 按需加载 `design-taste-frontend` / `ui-ux-pro-max`。常规改版只读输出含风格锚点、每屏视觉主体、量化排版与反 AI 模板禁令的规范；**从零建站、Golden Page 或核心视觉页优先用视觉原型模式**，允许 `designer` 在限定样板路径直接产出可渲染视觉原型与 Token CSS（可跑素材与浏览器检查），经 `1440px`/`390px` 截图定稿后再交 `builder` 工程化与接入业务。
  **阶段 B · 视觉审美审查与独立精修。** 从零建站、Golden Page、重大改版及重要 3D 渲染/光追成片打光与材质验收在实施且门禁通过后**默认执行**独立只读 `visual_reviewer`（`role: "design"`、`isolation: "shared"`，多页系统/深度改版用 `modes.deep`），常规改版按需执行。审查须实读带 `HEAD SHA` 与构建/采集来源的对应版本新鲜实拍（UI 至少桌面 `1440px` 与手机 `390px`；3D 成片覆全机位），无法读图、缺来源或来源陈旧（`STALE`）时立即拒收并回报视觉审查未完成，禁源码推断。核对实际定调方与审查目标（含兜底）跨模型家族，优先三家族错开（如定调 Gemini、实施 Codex、审图 Claude）；目标不可用、无法读图或同家族时按序核对 `trustedFallbacks`，用尽则报告缺口请用户授权；若审图与 `builder` 同家族，主会话收口前须对照定稿图复核质感还原度。明显 AI 模板感、层级失衡、3D 光影/材质明显走形或偏离定稿原型质感可判 `P1`；视觉问题享有**独立 1 轮视觉精修与复截复核**，不挤占代码审查修复额度。
- **Golden Page First。** 多页任务先串行定稿视觉原型、工程落地并验收样板页与 Token；扩展页沿用冻结的 Golden Page、Token CSS 与规范，直接进入实施验收，不再重跑 `designer`。
- **UI 验收。** 检查原型还原度、首屏视觉锚点、双端布局、长文案溢出、真实交互态与 `prefers-reduced-motion`。详见 [UI 编排手册](./references/ui-playbook.md)。
