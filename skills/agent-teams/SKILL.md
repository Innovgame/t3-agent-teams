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
| 主编排、上下文隔离、UI 定调与仲裁 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` | 汇总对话、探索结论和参考图，提炼验收标准和任务简报，集成改动并核实审查发现。 |
| 原子实施者 | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"high"}`（默认），仅疑难编码升 `max` | 按已厘清且无歧义的简报写代码、定向修复并运行确定性门禁。开放式探索与架构研判交给调研者。 |
| 只读调研与方案思考者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}`（默认），需求未明、复杂架构权衡或跨模块深层根因用 `{"thought_level":"xhigh"}` | 全新上下文、只读。用 CodeGraph 梳理大仓库，厘清问题和接口边界，每个符号、接口及依赖均附已核实的代码证据。 |
| 深度逻辑审查者 | `codex` | `gpt-6.2-astra` | `{"reasoningEffort":"xhigh"}`（默认），L 级高风险核心并发/安全最高升 `max` | 全新上下文、只读。检查逻辑正确性、边界条件、状态竞态、安全、性能与测试缺口。 |
| 跨模型家族全局审查者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"xhigh"}` | 全新上下文、只读。独立核查规格遗漏或偏移、跨模块隐式契约、架构一致性、过度设计及 UI 与文档同步。 |

Neon 默认负责编排和 UI 定调，Neon 与 Claude 主会话按原子实施者预设委派。Codex 主会话可直接完成单线实施，并行模块沿用该预设。Sol 的 `reasoningEffort` 仅允许 `high` 和 `max`。复杂并发、分布式竞态和复杂底层算法等疑难编码才用 `max`。

## T3 Code 委派协议

- 每个线程首次调用 `delegate_task` 前先调用一次 `orchestrator_capabilities`。核对 provider、model 和对应选项。若目标不可用，告知用户，按其已授权的模型或当前会话可直接完成的范围推进。
- **首次委派前强制 CodeGraph 预检。** 只要目标目录是代码仓库，首次调用 `delegate_task` 前（无论调研、架构评估、实施还是审查）均须运行本技能自带的 [ensure-codegraph.ps1](./scripts/ensure-codegraph.ps1)（macOS/Linux 用 [ensure-codegraph.sh](./scripts/ensure-codegraph.sh)，均支持传目标仓路径）。脚本先写入本地 `git info/exclude` 再非交互 `init`，**不污染 `git status` / `git diff`、Git hooks 与工作树**；**禁止以“纯只读评估 / 工作树有未提交改动”为由跳过**（仅用户明确禁止、无写权限或非代码目录除外）。派发 M/L 级审查前，在保持工作树代码不变的前提下再执行一次 `-Sync` / `--sync`，并将预检结果填入模板必填 `CodeGraph:` 字段。
- 用 T3 Code 的 `delegate_task` 委派，禁止使用 Antigravity 的 `invoke_subagent` 或 `swarm`。每次审查、复查或定向修复都新建一次 `delegate_task`，禁止用 `t3_thread_send` 续接旧工作线程。
- **异步唤醒与卡死诊断（不主动轮询）。** 使用异步委派并按工具返回唤醒继续，禁止轮询 `task_status` 或用 `sleep`、定时器监控；并行盲审时先发出两个独立任务再按唤醒收集结果。仅在用户提示卡住或明显超时时，主会话用单次 `t3_thread_read(..., view: "activity", limit: 6)` 诊断：仍在推进则如实回报并继续等；确认停滞在 `Provider retry`、反复调用工具无进展或任务发散时，立即用 `task_cancel` 结束旧任务（禁用 `t3_thread_interrupt` 和 `t3_thread_send`），压缩失败原因并收紧范围后新建 `delegate_task`。
- **子任务防挂起与自熔断。** 在每份简报中要求命令非交互且有退出边界（如 `git --no-pager`，禁止无超时的阻塞式 watch/dev server）。同一命令或同类门禁连续失败 **2 次**，或陷入 A-B 来回修改时，立即停手并回报已尝试方案、精确报错、根因假设及需主会话决策项。
- 设置 `delegate_task` 的 `role`。实施和定向修复用 `implementation`，审查和复审用 `review`，只读 UI 顾问用 `design`，只读调研与方案思考用 `research`。
- 子 Agent 不继承父会话对话。`task` 必须自包含，按角色提供所需证据或精确引用。审查者、调研者和 UI 顾问的任务明确要求只读。委派时按阶段选用 [任务与审查模板](./references/task-templates.md)。
- 任何读取未提交工作树改动的只读审查者、调研者或 UI 顾问都必须用 `isolation: "shared"`。主会话在读取期间保持工作树不变。`worktree` 从提交基线创建，无法读取这些未提交改动。
- 静态代码审查仅核查简报指定的本地证据，忽略本地全局或第三方的 `code-review` 等外部审查技能。批量执行只读命令，按预算收口。禁止不必要的网页搜索、外部 PR 查询和重型 shell 实验。

## 五项上下文防衰减机制

1. **探索、思考与实施分开。** 按需求清晰度和调研范围选择路径。
   - **明确且局部。** Neon High 主会话直接写简报交给 Sol High。
   - **陌生大仓库或长日志。** 新建只读 `role: "research"`、`isolation: "shared"` 任务，目标 `antigravity` / `gemini-4-neon`，用 `thought_level: "high"` 梳理文件地图、根因或扩展点与影响半径。主会话据此写简报交给 Sol High。
   - **需求未明、复杂架构权衡或跨模块深层根因。** 同样新建只读共享调研任务，档位用 `thought_level: "xhigh"`，厘清方案与接口边界。若涉及破坏性改动、公共 API/数据结构变更、引入新重型依赖或多条架构路线取舍，派发实施前先用 3–5 行核心结论向用户确认方向；单一清晰路径由主会话确认后直接派发实施切片，并将相关下游调用方纳入简报。
   - **CodeGraph 优先。** 预检就绪时优先用 MCP `codegraph_explore`；若宿主未加载该 MCP 工具（如工具预算截断），直接用只读 CLI `codegraph explore / node / callers / impact / affected`，不得误判为不可用。派发调研或审查前，主会话可对核心改动符号先跑 `codegraph callers / impact` 附进简报。不可用时定向检索并读取文件。
   - **代码证据。** 调研和方案中的每个符号、接口及依赖必须引用实际读过的 `file:line` 或已核实的 CodeGraph 输出。未核实的假设标为 `待证`，附下一步取证位置，禁止作为既定事实传给实施者。
2. **原子切片与限流。** 大任务必须拆成独立可验收的切片。按上述档位委派，每个任务只给压缩简报、精确读写文件清单、硬约束和验证命令。互不冲突的独立模块用 `isolation: "worktree"` 并发派给 2–3 个实施者，上限 3 个；`worktree` 实施者跑通门禁后须在各自 worktree 生成本地原子提交并回报分支与 commit SHA（禁止 push），主会话按依赖顺序合回主工作区（小冲突直接解、大冲突单线串行收口）。单线或存在依赖的改动按顺序用 `shared`。worktree 从提交基线创建，未提交内容不会带入，所需基线缺失时先串行处理依赖。
   - **简报前提冲突立即停手。** 若源码或编译、类型检查报错与简报前提冲突，Sol 必须立即停手，向主会话回报冲突前提与具体源码行号或诊断。禁止猜测或绕过冲突，此规则在首次发现冲突时触发。
3. **实施任务先跑确定性门禁。** 每个实施者交付完成前，须跑通项目适用的 `build`、`typecheck`、`lint` 和 `test`（前提冲突或阻塞回报不受此限，可在首次失败时立即返回）。主会话集成获准的改动，重新验证组合结果。已集成改动的门禁通过后才启动审查 Agent。单独的只读审查继续审阅原快照，并将已有构建或其他门禁失败随发现一并回报。
4. **分级审查。** 根据下表路由。主会话提供规格或验收标准、核心改动文件清单（显式排除无关生成物、大体积快照或样本、锁文件和 `node_modules`）、同一份按核心路径生成的原始 `git diff` 及 10–15 次工具调用预算。标明基线和待审快照，覆盖已暂存、未暂存及纳入交付的新文件。盲审期间不传实施日志或另一位审查者的结论。
5. **实施任务的 P0/P1 修复。** 主会话可直接做一至三行的小修。其余已确认的 P0/P1 用全新 Sol 任务修复，`reasoningEffort` 默认 `high`，仅疑难修复用 `max`。只传问题、精确行号与验证命令。重新跑适用门禁后，最多再做一轮增量复审。总上限为一轮自动修复和一轮增量复审。单独的审查始终只读，禁止自动修改文件。仍有争议时将证据和影响交给用户。

## S / M / L 审查路由

| 级别 | 场景 | 方式 |
| --- | --- | --- |
| **S** | 单文件小修、微小局部调整 | 主会话直接核对 diff 与验证结果，无审查子 Agent。 |
| **M** | 单包/单模块内的常规功能、多文件局部改动或中等缺陷修复 | 一次全新的 Astra XHigh 只读审查，由主会话仲裁；Codex 主会话单线直接实施时，并行补一位 Neon XHigh 跨家族盲审。 |
| **L** | 命中任一即强制 L 级（禁降判为 M）：跨 ≥2 个包/核心模块、合并多路并行切片/Wave、改公共 API/协议/配置/契约/生成器/安全敏感/脱敏或鉴权边界、核心架构、复杂重构或用户要求全面审查 | Astra（默认 XHigh，高风险核心并发/安全最高升 Max）与 Neon XHigh 各自接收相同规格和 diff，并行双盲审查。主会话去重、核实并分级。 |

以实际影响定级。两位审查者独立指出同一 P0/P1 时优先核实。单方给出具体证据时独立核验。过滤主观偏好。只有用户明确要求串行终审时，才在 Astra 后新建 Neon XHigh 抗锚定复审任务。复审者先读原始规格与 diff 并独立记下发现，再查阅 Astra 意见，分别输出逐条核验和独立遗漏。

## UI 定调与交付

- **UI 任务分流。** Neon、Claude 和 Codex 主会话直接定调局部样式、交互态补齐及沿用锁定仓库 Token 或已定稿 Golden Page 的页面，定调后代码改动仍直接交由 Sol 实施（Codex 顶层可直接单线实施）。
  从零建站、第 2 步 Golden Page 定调、任意主会话需确立新视觉方向或加载重型 UI 技能、重大改版，以及获准的视觉审查，先读下文手册，再委派全新只读 `antigravity` / `gemini-4-neon` 任务。设置 `role: "design"`、`isolation: "shared"`，`thought_level` 默认 `high`，全新多页设计系统或深度改版定调与审查在支持时用 `xhigh`。`design-taste-frontend` 和 `ui-ux-pro-max` 仅由设计子任务按需加载。
  实施前设计规范与实施后视觉审查各用独立的全新任务。视觉审查须等实施完成及门禁通过，仅在具备子任务可读的截图路径或明确授权的浏览器检查时派发（仅聊天粘贴的截图由主会话直接对照原图核对），期间共享工作树保持无写入。视觉发现与机制 5 共用最多一轮自动修复与一轮增量复审。
- **Golden Page First。** 多页任务先串行实施并验收一个样板页和主题 Token。第 5 步各子页沿用定稿的 Golden Page 和仓库 Token，直接进入实施与验收。`design` 定调只在第 2 步运行一次。
- **UI 验收。** 检查桌面与手机布局、长文案溢出、真实交互态和 `prefers-reduced-motion`。详见 [UI 编排手册](./references/ui-playbook.md)。
