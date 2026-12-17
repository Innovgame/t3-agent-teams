# T3 Code 任务与审查模板

按当前阶段复制对应模板，替换占位文本。模板标签可随用户的对话语言调整。子 Agent 的 `task` 自包含，保持文件清单与验收标准可核对。审查任务固定在同一待审快照，让两位盲审者独立完成判断。流程见 [技能入口](../SKILL.md)。各节标题列的是 Layer 0 默认值，运行时 `target` 以 [resolve-models.ps1](../scripts/resolve-models.ps1) / [resolve-models.sh](../scripts/resolve-models.sh) 的实际解析结果为准，用户当轮明确指定的模型优先。`project` / `local` 覆写须经用户明确确认。仅可信 `user` 全局配置中原有的 `fallbacks` 属于预授权兜底。

## 运行时解析与容错细则

按[任务分类与知识手册](insights.md)选择领域检查项。仅对非审查任务按需核实项目知识，隔离待证事项。长期评测用 metrics 在仓库外保存基线。

CLI 0.3+ 新任务按[运行时手册](runtime.md)启用 `--runtime`，逐波预留名额并读取 allocation.target。未确认回执的请求保持占位。按实际终态记录故障，禁止绕过冷却、重试上限或独占约束。

实施前按[交付手册](delivery.md)冻结必需任务、范围和门禁。给每路简报附结构化 report 要求。由主会话执行 verify、核实并记录仲裁，最后运行 check。只有证据与当前快照匹配且检查通过才能报告签收。

多波次实施、双盲审和跨线程交接按[断点手册](./checkpoints.md)处理。先保存整波请求，再连续派发。收到唤醒后补记回执和结果。无 CLI 时继续使用结构化交接。

1. 每个线程首次 `delegate_task` 前先调用一次 `orchestrator_capabilities`，再运行 [resolve-models.ps1](../scripts/resolve-models.ps1) `-RepoPath <目标仓> -Json` 或 macOS/Linux 的 [resolve-models.sh](../scripts/resolve-models.sh) `--repo <目标仓> --json`。
   读取 `~/.t3/agent-teams.json`（可用 `T3_AGENT_TEAMS_CONFIG` 改路径）及项目覆写。配置非法时中止并报错；`project` / `local` 覆写若标记 `approval=required`（JSON 为 `approvalRequired: true`），须经用户明确确认才可执行。
2. 用户当轮明确指定的模型优先。`delegate_task.target` 必传结构化 JSON 对象（`providerInstanceId`、`model`、`options`），禁传 `null` 或字符串化 JSON。按场景将展开后的 `modes` 对应项用作 `target.options`，未定义时用角色 `options`。
   按 `orchestrator_capabilities` 核对 provider、model 与 options。目标不可用时告知用户，仅按解析结果的 `trustedFallbacks` 顺延，直接使用该目标已展开的 `modes` 或基础 `options` 并报告实际目标；其余情况停下请用户授权。
   每波派发前重新解析。仅用户层允许 `temporary`。到期后恢复常规配置。先核对审批，再读实际目标。`fallbackPromoted=true` 时报告已启用的备用模型。`blocked=true` 时暂停该角色，保留已完成的结果，继续无依赖工作。禁用项不得再从旧上下文或项目候选中补回。
   用户限定本任务或本会话全 Astra 时，每波传 `-AstraOnly` / `--astra-only`，明确授权同家族审查时另传 `-AllowSameFamilyReview` / `--allow-same-family-review`。在交接中记录范围，结束即停传。参数只追加本次授权，保留用户层禁用列表。
   **同家族例外优先于下文跨家族要求。** 仅在用户明确授权或有效 `temporary.allowSameFamilyReview=true` 且跨家族不可行时，同家族独立调研和前审按原分工继续。M/L 需要双审时仍须并行新建两个只读任务，同一冻结快照，分别审逻辑与规格，互不传递结论。主会话独立核验并披露同家族覆盖。视觉审查仍须实读新鲜截图。
   `orchestrator` 只提示顶层选型，当前会话模型由用户控制。
   非瞬时 `research`、`implementation`、`review`、`design` 统一 `mode: "async"`。禁用 `mode: "wait"`，其等待窗口上限为 45 秒，超时不代表任务结束。
   - 执行 `/compact` 或上下文自动压缩后首次 `delegate_task` 前核对顶层字段 `task`、`role`、`isolation`、`mode`、`clientRequestId`、结构化 `target` 对象及对应的 `target.options`。禁止用 `id`、`prompt`、`implement`、`provider` 等猜测的别名。Antigravity 用 `thought_level`，Codex 用 `reasoningEffort`，禁用 `thinkingLevel`。参数或选项首次报错即重读工具 schema 或 `orchestrator_capabilities`，核实后再重试，禁猜键名。
   - 跨家族调研、双盲审查或独立切片并行时，在同一模型回合一次发完该波全部 `delegate_task` 调用（`mode: "async"`），再结束回合等系统唤醒。禁止拆成每回合一条的串行派发。
   - 跨多个里程碑的会话若已多次压缩或上下文逼近 ~400K tokens，主动建议用户带结构化交接摘要开新线程。按红线 5 列出已完成项、未决问题、关键路径和下一委派边界。
3. 首次委派前对目标仓运行 [ensure-codegraph.ps1](../scripts/ensure-codegraph.ps1) 或 [ensure-codegraph.sh](../scripts/ensure-codegraph.sh)。普通只读调研、架构评估和脏工作树照常预检。仅用户明确禁止运行、无执行权限或非代码目录可跳过并记录原因。
   - 常规预检先写本地 `git info/exclude` 再非交互 `init`。M/L 审前冻结工作树并补跑 `-Sync` / `--sync`。
   - 用户明确禁止任何磁盘写入时，首次预检及下文所有同步步骤均改用 `-ReadOnly` / `--read-only`，零写入检测既有索引，与 `-Sync` / `--sync` 互斥。禁止写排除项、初始化或刷新。将实际结果填入 `CodeGraph:`，无法确认索引覆盖当前快照时标为不可用并直接核对源码。
4. Three.js / React Three Fiber / WebGL / WebGPU / TSL 项目在简报中点名已安装的 `threejsresources` MCP（含 Lazy 延迟加载）：`threejs_search_guides` → `threejs_get_guide`、`threejs_get_code_snippet`，GLSL 转 TSL 必用 `threejs_convert_glsl_to_tsl`。按当前版本查证，禁凭旧记忆写 API 或 TSL。
5. 主会话与子任务均须使用非交互且有退出边界的命令。批量先验证 1 项再展开。同一工具或批量操作连续同类失败 2 次即熔断，停止重试并回报尝试、精确报错、根因假设与待决项。

## 独占外部状态环境契约

桌面 GUI 应用、单一硬件或仿真 MCP 端点、共享浏览器视图仅由主会话或唯一指定执行者串行持有写权限。简报写明执行者和快照路径，交接前先停止操作。其他只读调研、审查和视觉角色仅消费不可变落盘工件与截图快照，禁止并发操作活动端点。

## 1. 只读调研与方案思考 · 按能力分流

按上述预检结果填写 `CodeGraph:`。每路都新建只读任务，设置 `role: "research"`、`isolation: "shared"`。复用现有角色和档位，无需扩展 Schema。

- 单路常规探索、广度调研、长日志或联网对标用 `researcher` 默认档。需求未明、复杂架构权衡或跨模块深层根因用 `modes.deep`。
- 并行 ≥2 路互补或诊断型调研、高风险纯只读评估默认跨家族。广度/联网走 `researcher`，本地源码、协议、逻辑与边界深审复用已解析的 `logic_reviewer`，常规用 `plan_critique`，深度用 `plan_critique_high_risk`。按覆写和兜底后的实际家族核对，无法错开时报告缺口。同质机械分片可同模型并行。
- 档位只决定推理强度。若 `logic_reviewer` 参与推演方案，触发第 2 节时仍须新派与实际方案作者跨家族的前置审查者。

```text
任务
在全新上下文中调研这项需求或已观察到的故障，厘清实现方案与接口边界。[一句话目标或实际症状]
可读范围：[相关目录、文件、日志片段与可用的只读复现命令]
明确排除：禁止把仓库历史截图或未跟踪跑分产物（如 bench-output/、assets/showcase-*、旧快照）当作当前 HEAD 的效果图。确需引用历史 scorecard 或基准图时，须标为「历史参考」，同时注明文件 mtime 与对应提交基线。
CodeGraph：[必填：已就绪（.codegraph/ 已初始化/同步，优先 codegraph_explore，MCP 未加载时直接用只读 CLI：codegraph explore / node / callers / impact / affected；无需重复探测 .codegraph，严禁子任务自行 init/sync） | 不可用（原因：...）]
领域 MCP：[Three.js / R3F / WebGL / WebGPU / TSL 项目必填：**优先且首先**只读调用本机 `threejsresources` MCP（若为延迟/Lazy 加载，按名称唤醒 `threejs_search_guides` → `threejs_get_guide`、`threejs_get_code_snippet`；GLSL 转 WebGPU TSL **必用** `threejs_convert_glsl_to_tsl`）并结合本地 `node_modules/three` 源码核验；在 `threejsresources` 与本地源码已回答问题时，**禁止发起冗余的外部 `web_search`**；非 Three.js 项目可省略本行]
约束：保持只读。若 CodeGraph 已就绪，优先用于定位符号源码、调用路径和影响范围；不可用时定向检索并读取文件。索引初始化与同步由主会话负责。
收敛预算：[常规 8–12 次、深度 12–18 次只读调用，按路指定上限]。只查本路问题，证据足够即收口。预算耗尽立即停手，分项回报已完成项与证据、未完成项、阻塞原因及最小下一步。
证据要求：每个符号、接口及依赖必须引用实际读过的 file:line 或已核实的 CodeGraph 输出。将未核实的假设标为「待证」，列出下一步取证位置。主会话只能将已核实的前提作为事实写入实施简报。
涉及当前版本 UI / 3D 渲染实拍时，只核验主会话提供的当轮实拍与来源。禁止将历史截图或旧 scorecard 混作当前 HEAD 证据，未核验新鲜度的画面一律标为「STALE/待证」。
所有命令须非交互且有退出边界。同一命令或同类门禁连续失败 2 次，或陷入 A-B 来回修改时，立即停手并回报「已尝试方案 / 精确报错 / 根因假设 / 需主会话决策项」。

回报
- 文件地图：给出仓库相对路径、符号及其与目标的关系，附证据。
- 根因或扩展点：附最小证据，列明待证项。
- 影响半径：相关 callers / callees、受影响的模块和测试。
- 已厘清方案与接口边界：给出已确认的行为、接口契约和模块职责，单列仍需主会话厘清的前提。
- 建议实施切片：候选改动文件、依赖顺序和最小验收命令。
```

## 2. 方案前置对抗审查 · Codex gpt-6.3-astra（默认 High / 核心高风险 XHigh）

命中任一条件时启用。第一项是经深度调研推演的复杂/高风险实施方案。若调研后收敛为明确局部 S 级、常规单模块 M 级或纯只读结论且未命中其他条件，则默认跳过。其他条件包括跨 ≥2 个核心模块、公共 API 或协议变更、持久化或对外 Schema 变更、并发状态机、鉴权或安全边界、拆给多路 `worktree` 并行实施的切片接口契约，以及用户明确要求先审方案再写码。委派时设置 `role: "review"`、`isolation: "shared"`，使用已解析的 `logic_reviewer.modes.plan_critique`，核心并发（含状态机）、安全鉴权或大型重构（含不可逆 Schema 迁移）用 `modes.plan_critique_high_risk`。将实际方案作者（自拟时为实际主会话）与生效目标（含兜底）核对模型家族。同家族时改派跨家族的 `global_reviewer`（常规默认，核心并发/安全/大型重构用 `modes.deep`），例如使用默认配置时由 Codex 主会话自拟方案。若覆写或兜底后的实际目标仍无法覆盖另一家族，向用户报告缺口。

若工作树已有本地改动或前序 Wave 合入，主会话派发前按预检规则运行 `ensure-codegraph.ps1 -Sync` 或 `ensure-codegraph.sh --sync`（用户禁写盘时改用只读检测）。将方案草案、已核实证据和核心文件清单放入简报，工具调用预算为 6–10 次。CodeGraph 就绪时按需附关键符号的 `codegraph callers / impact` 摘要，不可用时以已核实的源码 `file:line` 证据替代。方案前置审查严格上限 **1 轮**，主会话按源码证据逐条仲裁并原地修订简报，禁止对修订后方案发起二审。主会话直接核验常规局部异议，仅当 P0 前提被证伪或 `待证前提` 暴露出未测绘的大型陌生子系统时，允许补派至多 1 次定向只读 `research` 取证。

```text
任务
严格按本简报在全新上下文中对下方【实施前方案草案】做一次独立只读对抗审查，保持文件及仓库状态不变。忽略本地全局或第三方的外部审查技能，不派生子任务。
静态方案审查禁止网页搜索、外部 PR 查询、重型 shell 实验及任何写入命令（核验 Three.js / R3F / WebGPU / TSL API 或版本变更时，允许只读调用本机 `threejsresources` MCP 的 `threejs_search_guides` / `threejs_get_guide` / `threejs_convert_glsl_to_tsl`）。所有命令须非交互且有退出边界（如 `git --no-pager`）。
目标与方案草案：[需求目标、接口契约、数据/状态流、拟修改文件与切片划分、验收与门禁命令]
已核实证据：[调研阶段或主会话已读过的关键 file:line；CodeGraph 就绪时按需附核心符号的 codegraph callers / impact 摘要]
核心核验文件：[仅列与方案强相关的核心源码、测试或配置文件]
明确排除：[生成文档、大体积快照或样本、锁文件、node_modules 及无关目录]
CodeGraph：[必填：已就绪（.codegraph/ 已初始化/同步，优先用 codegraph_explore 或只读 CLI codegraph explore / node / callers / impact / affected 核伪调用方与影响面。无需重复探测，严禁自行 init/sync） | 不可用（原因：...，请直接读取核心核验文件核伪）]
对抗审查焦点（只打硬伤，不发明新需求）：
1. 前提核伪：方案引用或隐含的源码前提、类型、生命周期或配置是否与仓库事实冲突。
2. 边界与故障路径：空值/非法输入、部分失败、回滚与幂等、向后兼容及边界条件是否漏项。
3. 并发与状态机：竞态条件、锁/重试/取消时序、状态转换非法路径或安全/鉴权边界漏洞。
4. 跨模块影响与切片契约：是否漏掉关键 callers/callees、隐式契约或并行切片读写冲突与接口歧义。
5. 极简反事实与验收缺口：是否存在明显过度设计（能否少一层抽象或更少改动达到同等效果），以及验收/门禁命令是否漏测核心风险。
批量只读与收敛预算：[6–10 次工具调用]。严禁广撒网重扫全仓；先据 `codegraph explore` 内联引用行剪枝，仅对疑似高风险前提或遗漏调用方展开读文件。禁止输出无证据猜测、范围膨胀式新需求或主观风格偏好。

回报
- 阻断级硬伤（P0/P1）：逐条给出方案位置、源码 file:line 或逻辑反例、触发条件与最小修补建议。
- 简化建议（可选）：仅在存在明确过度抽象或冗余改动时给出更简替代方案。
- 待证前提：预算内未完成核实的风险点与最短取证位置。
- 无阻断项时直接输出 PASS，并简述已核验的核心边界。
```

## 3. 原子实施 · Codex gpt-6.3-astra（默认 High）

该角色只按已厘清且无歧义的简报写代码、定向修复并运行确定性门禁。开放式仓库探索和架构研判由调研任务处理。用已解析的 `builder` 默认档位处理常规切片。复杂并发、分布式竞态、复杂底层算法等疑难编码用 `modes.hard_coding`。

**隔离成本与基线核验**。单线、有依赖或重构建默认用 `shared` 串行。仅当 2–3 路无冲突写入确需并发、提交基线及依赖产物就绪，且节省的时间足以抵消检出、冷编译和内存开销时，才用 `worktree`。重构建最多 2 路。

- `worktree` 只带提交基线。核对依赖、工具链版本及门禁需要的未跟踪构建产物能否在隔离环境中复用或从该提交重建。缺失时先补齐基线或回到 `shared`。
- 大仓要估算每份 Rust `target/`、C++/WASM 冷编译、巨型 `node_modules` 的耗时与磁盘占用，以及多套编译器和 LSP 的峰值内存。收益不明时串行。
- `t3_thread_launch` 或 `/compact` 的交接摘要记录依赖、基线、已写路径与剩余任务，禁止硬编码下一轮的 `worktree` 策略。接手后按当前成本重新评估。

```text
任务简报
目标：[一个可验收的改动，以及必要的业务背景]
验收：[可观察行为和边界条件]
工作基线：[当前提交或明确的依赖结果]
CodeGraph：[必填：`shared` 模式填「已就绪（按需用 codegraph_explore 或只读 CLI 定位调用方，无需探测 .codegraph，不自行 init/sync）」或「不可用（原因：...）」；`worktree` 隔离目录不含主仓未跟踪索引，填「不可用（worktree 隔离基线，依赖下方已核实前提）」]
领域 MCP：[Three.js / R3F / WebGL / WebGPU / TSL 项目必填：遇 API 用法、版本迁移、Shader/TSL 编写或报错排障时，**优先且首先**唤醒本机 `threejsresources` MCP（`threejs_search_guides` → `threejs_get_guide`、`threejs_get_code_snippet`；GLSL 转 TSL **必用** `threejs_convert_glsl_to_tsl`）并对照本地 `node_modules/three`，避免凭过期记忆硬写或发起冗余 `web_search`；非 Three.js 项目可省略本行]
可读文件：[精确路径]
已核实前提与接口引用：[每条关键接口、符号或依赖附 file:line 或已核实的 CodeGraph 输出；未核实的待证项留在主会话，不写入本简报]
可修改文件：[精确路径，与其他并行实施者互不重叠]
硬约束：[仓库规范、外部契约、兼容性或禁止改动的路径]
验证命令：[项目适用的 build、typecheck、lint、test 及执行目录]
收敛预算：[按切片指定调用上限，预留验证次数]。只读写限定文件，聚焦验收与门禁，禁止发散扫仓。预算耗尽立即停手，分项回报已完成项与证据、未完成项、阻塞原因及最小下一步。
简报前提冲突：源码语义、接口契约、改动范围或编译/类型检查报错与简报前提冲突时，立即停手并回报冲突前提与具体源码行号或诊断（禁止猜测或绕过）。仅行号或空行偏移且同一文件内可唯一按内容定位目标时，按实际位置继续并在回报中注明真实行号。
所有命令须非交互且有退出边界。同一命令或同类门禁连续失败 2 次，或陷入 A-B 来回修改时，立即停手并回报「已尝试方案 / 精确报错 / 根因假设 / 需主会话决策项」。

回报
- 改动文件与每项验收证据。
- 实际执行的命令、退出结果、失败或阻塞。
- 交接引用：使用 `worktree` 时，门禁通过后生成本地原子提交并回报 `worktreePath`、`branch` 与 `commit SHA`（禁止 push）。使用 `shared` 时保留工作树改动供主会话核对。
```

## 4. 深度逻辑与安全审查 · Codex gpt-6.3-astra（默认 XHigh / 高风险 L 级最高 Max）

委派使用已解析的 `logic_reviewer`。M 级与常规 L 级用默认档位，L 级高风险核心并发或安全审查用 `modes.code_review_max`。派发前，主会话列出核心源码、测试和配置，明确排除无关生成物、大体积快照或样本、锁文件和 `node_modules`，并为每位审查者设定 10–15 次工具调用的预算。

派发审查前，主会话在保持工作树代码不变的前提下按预检规则执行 `ensure-codegraph.ps1 -Sync`（或 `ensure-codegraph.sh --sync`）刷新索引（用户禁写盘时仅作零写入检测），并可将核心改动符号的 `codegraph callers / impact` 摘要附入输入区。

```text
任务
严格按本简报在全新上下文中完成一次独立只读审查，保持文件及仓库状态不变。忽略本地全局或第三方的 `code-review` 等外部审查技能，不派生子任务。
静态审查禁止不必要的网页搜索、外部 PR 查询、重型 shell 实验及任何会写入文件的命令（涉及 Three.js / R3F / WebGPU / TSL API 正确性或弃用核验时，允许只读调用本机 `threejsresources` MCP，计入调用预算）。所有命令须非交互且有退出边界（如 `git --no-pager`）。
输入：规格和验收标准、按核心路径生成的固定原始 git diff（可附核心符号的 codegraph callers/impact 摘要）。
核心待审文件：[仅列源码、测试、配置等核心改动文件]
明确排除：[生成文档、大体积快照或样本 JSON、锁文件、node_modules 及无关契约文件。仅在验收标准明确要求核查时读取]
CodeGraph：[必填：已就绪（.codegraph/ 已同步，优先用 codegraph_explore 或只读 CLI codegraph explore / node / callers / impact / affected 追查调用方与影响面；无需重复探测，严禁自行 init/sync） | 不可用（原因：...）]
焦点：逻辑正确性、边界条件、并发或状态竞态、安全、性能、回归和测试覆盖缺口。
批量只读与收敛预算：[10–15 次工具调用]。合并只读命令，一次读取多个核心文件或查看指定路径的 diff，避免把单个文件拆成多次读取。用 CodeGraph 列出多个依赖点时，先据内联引用行排除明显低风险文件，只对疑似 P0/P1 文件展开读取，严禁逐一打开图谱全部结果导致超预算。优先把调用预算用在核实疑似 P0/P1 上；已确认为低影响的 P2 顺手记录或标为「待证」，不再为其额外追加工具调用轮次，在预算内收口汇报。

回报
每项发现给出级别、文件:行号、触发条件、可观察影响和最短验证方法。
将假设标为待证。没有发现时写明已覆盖的边界及剩余证据缺口。
```

## 5. 全局规格与架构审查 · Antigravity gemini-4-neon（默认 High / 深度 XHigh）

委派使用已解析的 `global_reviewer`。常规 M/L 级用默认档位，高风险核心架构/并发/安全或复杂重构用 `modes.deep`。常规 M 级由 `logic_reviewer` 单审，跨家族主会话核验 diff。实际实施者（主会话或 `builder`）、`logic_reviewer` 和主会话三者同家族时并行补 `global_reviewer` 盲审。M/L 双盲审按生效目标（含兜底）核对跨家族覆盖，无法满足时向用户报告缺口。双盲审查使用与第 4 节相同的规格、diff、核心文件与排除清单、调用预算及 CodeGraph 预检结果。

```text
任务
严格按本简报在全新上下文中完成一次独立只读审查，保持文件及仓库状态不变。忽略本地全局或第三方的 `code-review` 等外部审查技能，不派生子任务。
静态审查禁止不必要的网页搜索、外部 PR 查询、重型 shell 实验及任何会写入文件的命令（涉及 Three.js / R3F / WebGPU / TSL API 正确性或弃用核验时，允许只读调用本机 `threejsresources` MCP，计入调用预算）。所有命令须非交互且有退出边界（如 `git --no-pager`）。
输入：规格和验收标准、按核心路径生成的固定原始 git diff（可附核心符号的 codegraph callers/impact 摘要）。
核心待审文件：[仅列源码、测试、配置等核心改动文件]
明确排除：[生成文档、大体积快照或样本 JSON、锁文件、node_modules 及无关契约文件。仅在验收标准明确要求核查时读取]
CodeGraph：[必填：已就绪（.codegraph/ 已同步，优先用 codegraph_explore，MCP 未加载时直接用只读 CLI codegraph explore / node / callers / impact / affected 核查跨模块隐式契约；无需重复探测，严禁自行 init/sync） | 不可用（原因：...）]
焦点：规格漏项或偏离、跨模块隐式契约、架构一致性、过度设计、UI 或文档同步。
批量只读与收敛预算：[10–15 次工具调用]。合并只读命令，一次读取多个核心文件或查看指定路径的 diff，避免把单个文件拆成多次读取。用 CodeGraph 列出多个依赖点时，先据内联引用行排除明显低风险文件，只对疑似 P0/P1 文件展开读取，严禁逐一打开图谱全部结果导致超预算。优先把调用预算用在核实疑似 P0/P1 上；已确认为低影响的 P2 顺手记录或标为「待证」，不再为其额外追加工具调用轮次，在预算内收口汇报。

回报
每项发现给出级别、文件:行号、对应验收标准或契约、触发条件和影响。
指出能独立核实的缺口。没有发现时写明覆盖范围和剩余证据缺口。
```

## 6. 按明确要求进行抗锚定串行复审 · Antigravity gemini-4-neon（默认 High / 深度 XHigh）

仅在用户明确要求串行终审时启用。主会话在 `logic_reviewer` 完成后，用与第 5 节相同的 `global_reviewer` 路由新建本轮全局审查任务。首审材料以 `childThreadId` 或仓库检出目录之外的临时报告文件路径提供，供审查者在阶段二读取。

```text
全程约束
严格按本简报完成一次只读复审，保持文件及仓库状态不变。忽略本地全局或第三方的 `code-review` 等外部审查技能，不派生子任务。所有命令须非交互且有退出边界（如 `git --no-pager`）。
核心待审文件：[仅列源码、测试、配置等核心改动文件]
明确排除：[生成文档、大体积快照或样本 JSON、锁文件、node_modules 及无关契约文件。仅在验收标准明确要求核查时读取]
批量只读与收敛预算：[两个阶段共用 10–15 次工具调用]。合并只读命令，一次读取多个核心文件或查看指定路径的 diff，避免把单个文件拆成多次读取。用 CodeGraph 列出多个依赖点时，先据内联引用行排除明显低风险文件，只对疑似 P0/P1 文件展开读取，严禁逐一打开图谱全部结果导致超预算。优先把调用预算用在核实疑似 P0/P1 上；已确认为低影响的 P2 顺手记录或标为「待证」，不再为其额外追加工具调用轮次，在预算内收口汇报。

阶段一
先阅读原始规格、验收标准、按核心路径生成的固定原始 git diff 与核心待审文件。
CodeGraph：[必填：已就绪（.codegraph/ 已同步，优先用 codegraph_explore，MCP 未加载时直接用只读 CLI codegraph explore / node / callers / impact / affected；严禁自行 init/sync） | 不可用（原因：...）]
静态审查禁止不必要的网页搜索、外部 PR 查询、重型 shell 实验及任何会写入文件的命令。
独立记录疑点、触发条件、影响和行号。完成本阶段后再打开 首审报告。

阶段二
此时才用 t3_thread_read 读取 首审的 [childThreadId]，或打开 [检出目录外的临时报告文件]。
按证据核验每条发现，保留阶段一记录。

输出
## 首审发现逐条核验
每条标记确认、驳回或证据不足，列出文件:行号与判断依据。

## 独立发现
列出阶段一发现且首审未覆盖的缺口，附验收项、触发条件、影响与文件:行号。
无新增发现时写明实际覆盖范围。
```

## 7. 定向 P0/P1 修复 · 全新 Codex gpt-6.3-astra（默认 High）

仅用于实施任务。按已厘清的简报定向修复并运行确定性门禁，范围限于已核实的问题。使用已解析的 `builder`，默认档位适用于常规修复，第 3 节所述的疑难编码用 `modes.hard_coding`。

```text
任务
在全新上下文中按精确范围修复以下已核实的问题并运行门禁。开放式探索或架构研判交回主会话。
- [P0/P1] [精确文件:行号] [触发条件、实际影响、预期行为]

改动范围：[精确可修改文件]
CodeGraph：[必填：`shared` 模式填「已就绪（按需用 codegraph_explore 或只读 CLI 定位调用方，无需探测 .codegraph，不自行 init/sync）」或「不可用（原因：...）」；`worktree` 填「不可用（worktree 隔离基线，依赖上述已核实定位）」]
验证命令：[能证明修复的命令及适用门禁]
收敛预算：[按修复范围指定调用上限，预留验证次数]。预算耗尽立即停手，分项回报已完成项与证据、未完成项、阻塞原因及最小下一步。
简报前提冲突：源码语义、接口契约、改动范围或编译/类型检查报错与简报前提冲突时，立即停手并回报冲突前提与具体源码行号或诊断（禁止猜测或绕过）。仅行号或空行偏移且同一文件内可唯一按内容定位目标时，按实际位置继续并在回报中注明真实行号。
所有命令须非交互且有退出边界。同一命令或同类门禁连续失败 2 次，或陷入 A-B 来回修改时，立即停手并回报「已尝试方案 / 精确报错 / 根因假设 / 需主会话决策项」。

回报
逐条说明修复结果、命令与退出结果。阻塞项附可复核证据。
```

## 主会话仲裁细则 · 默认 Gemini 4 Neon High

| 级别 | 判定 |
| --- | --- |
| P0 | 严重且可触发的问题，例如数据丢失、可利用的重大安全缺陷，或核心流程完全不可用。 |
| P1 | 影响验收或稳定性的明确缺陷，例如高影响回归、可触发的竞态或重要跨模块契约破坏。 |
| P2 | 有证据的低影响问题，作为后续信息记录。 |

1. 按失效机制去重，保留可复核的证据和行号。两方独立指出同一 P0/P1 视为高置信发现。
2. 单方指出具体触发路径时，核实后按影响分级。过滤无证据的推断和主观偏好。
3. 仅实施任务进入 P0/P1 修复。一至三行的小修由主会话直接完成，其余已确认 P0/P1 按第 7 节交给全新的 `builder`，疑难修复用 `modes.hard_coding`。共用一轮自动修复预算。单独的审查始终只读，将已有门禁失败与审查发现一并回报。
4. 实施修复后重跑适用门禁，根据风险发起至多一轮增量复审。复审输入包含相关验收项、增量 diff 和改动文件。已有争议仍无法收口时，向用户呈现未决问题、证据与影响。
5. 方案前置对抗审查（第 2 节）独立于实施后代码审查，不占用第 3–4 条的修复与复审轮次。主会话按源码证据逐条仲裁，标为「采纳」「驳回（附源码依据）」或「交用户拍板」，并将采纳项原地写入方案与实施简报。严格上限 1 轮，禁止对修订后方案发起二审。主会话直接核验常规局部异议，仅当 P0 前提被证伪或 `待证前提` 暴露出未测绘的大型陌生子系统时，允许补派至多 1 次定向只读 `research` 取证。无论是否触发方案前置审，涉及破坏性改动、公共 API 变更、持久化或对外 Schema 变更、引入重型依赖或实质路线分歧时，须先用 3–5 行核心结论向用户确认方向，再进入实施（或按用户要求仅交付只读方案结论）。

## 卡死诊断与剪枝重启 SOP

并行任务一次发完后立即结束当前回合，等待 T3 异步唤醒。禁止主动轮询 `task_status` 或用 `sleep`、定时器监控；仅当唤醒通知明确要求读取结果时，才用对应任务 ID 调用 `task_status`。仅在用户提示卡住或明显超时时启动以下流程。

1. **诊断。** 主会话用子线程 ID 调用一次 `t3_thread_read(..., view: "activity", limit: 6)`。仍有实际进展则如实回报并继续等唤醒。若记录显示持续停在 `Provider retry`、反复调用工具无进展或任务发散，进入下一步。
2. **取消。** 确认卡死或发散后，立即用旧任务的 ID 调用 `task_cancel`。禁止用 `t3_thread_interrupt` 或 `t3_thread_send` 处理旧任务。取消完成后先核对并保全旧任务已写入的文件、提交与交付物，再评估降级回 `shared` 串行重派，禁止盲目叠加新 `worktree`。
3. **剪枝重启。** 简报只保留必要证据和失败原因。优先把失败原因转成硬约束，按需补充排除目录、合并批量只读命令、收紧核心文件清单及调用预算（例如 5–10 次），再用全新的 `delegate_task` 重跑。仅在用户明确授权时才调整推理档位。方案前置审因卡死或 `Provider retry` 取消后的剪枝重跑归属同一轮，累计最多重启 1–2 次。耗尽重启次数仍失败时终止方案前置审，并向用户报告覆盖缺口。

## Worktree 合回审计与安全确认回收 SOP

1. 主会话按依赖顺序合回并跑通组合门禁。停止相关写入，确认可信集成分支的完整引用和当前提交。基线须使用大小写完全匹配的直接引用。单仓只读审计需要 Node.js 20+ 和 Git。运行 [audit-worktrees.ps1](../scripts/audit-worktrees.ps1)（`-RepoPath <repo> -BaseRef refs/heads/main -Json`）或 [audit-worktrees.sh](../scripts/audit-worktrees.sh)（`--repo <repo> --base-ref refs/heads/main --json`）。默认仅考虑 `~/.t3/worktrees` 下的 `t3/` 分支。可用 `-BranchPrefix` / `--branch-prefix` 指定分支前缀，用 `-PathPrefix` / `--path-prefix` 指定工作树根目录。
2. 对照交接记录逐项核对物理路径 `physicalPath`、`branch`、`tipOid`、`baseOid`、保护状态和原因。仅 `safe_merged_candidate` 可提请确认。`patch_equivalent_candidate`（补丁等价）仅供人工复核，保留所有 `protected_*` 工作树。宽松的文件状态配置可能掩盖改动，此时即使工作树看似干净也会标为 `protected_unknown`。严禁按 `git cherry` 自动删分支，严禁盲用 `--force` 或自动全仓 `git worktree prune`。
3. 经用户确认单个指定路径后，移除前复核路径、分支和提交未变，工作树未在使用、无改动、无被忽略的关键文件且已合入可信基线。仍满足条件才执行非强制 `git worktree remove <path>`，失败即停。默认保留分支，清理分支需单独确认。
