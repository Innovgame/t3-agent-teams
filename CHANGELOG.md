# 更新日志

本文件记录 `t3-agent-teams` 的所有重要变更。

编排遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/zh-CN/1.1.0/)，后续发行采用 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [1.3.0] - 2026-12-14

### Added

- **视觉证据新鲜度红线（#5）。** 只读调研隔离历史产物；当前 UI / 3D 验收须核对工作树、校验预览构建并现拍留存溯源信息。补充三步门禁与反合理化拦截表，模板 A2 明确拒收 `STALE` 证据。
- **新鲜度回归评测（#5）。** 新增 `evaluateVisualFreshness` 单题诊断和 `discipline.visualEvidence` 线程遥测。[实机盲测 A/B](./evals/BENCHMARKS.md) 中，旧图误读、未校验预览截屏和人工指正分别从 6、4、2 次降至 0 次。
- **主会话越界直改遥测（#6）。** `evals/scripts/extract-transcript-metrics.mjs` 新增向后兼容的 `discipline.orchestratorEdits`，记录直改调用次数（`directRepoEditCalls`）、大段直改次数（`bigRepoEditCalls`）、高上下文下的大段直改次数（`bigRepoEditsAtHighContext`）及涉及的仓库文件（`editedRepoFiles`）。覆盖常规和多块编辑工具、`apply_patch`（识别 `*** Move to:` 并跨 hunk 累计改动行数）及 compact 日志中截断的 JSON，排除临时和草稿目录。`evals/tests/evals.test.mjs` 新增 14 项回归测试，全套 70/70 通过。

### Changed

- **技能主文件按渐进披露重构（#6）。** `skills/agent-teams/SKILL.md` 置顶 6 条主会话红线，明确全局直改不超过 3 行、委派前预检、只用 T3 委派、异步派发后禁止轮询 `task_status`、上下文接近 200K token 或到达里程碑时执行 `/compact`、视觉实拍隔离保存。长篇细则完整移至 `references/task-templates.md` 与 `references/ui-playbook.md`，后者明确禁止 bench/capture 脚本将实拍产物写回仓库的 `bench-output/` 或 `assets/`。同步更新双语 README。
- **CI 同时限制行数与字符数（#6）。** `.github/workflows/ci.yml` 将主文件原有的 ≤ 70 行门禁改为 ≤ 120 行且 ≤ 7,500 字符，Windows（PowerShell）与 Linux（Node）均先将 CRLF 规范化为 LF。主文件从 70 行 / 8,879 字符调整为 115 行 / 6,792 字符（**-23.5%**），最长行从 691 字缩短至 231 字。

### Fixed

- **修复预览截屏漏计（#5）。** 遥测解析器可从截断日志中的 `import { preview } from 'vite'` 识别预览，并追踪 `write_file` / `Write` 写入、随后由 Shell 执行的截屏脚本，按执行前的构建或时间检查判定是否漏检。
- **统一不同换行符下的技能预算统计（#6）。** `skillBudget()` 在统计字符数和估算 token 前将 CRLF 规范化为 LF，使以 CRLF 检出的文件与 CI 门禁采用相同口径。

## [1.2.1] - 2026-12-13

### Added

- **双语 README 端到端 3D / UI 三家族闭环实拍案例。** 收录 KRONOS M1（Three.js r187 实时 PBR + 三层 Token HUD）双端精修实拍图 `assets/e2e-kronos-desktop.png` 与 `assets/e2e-kronos-mobile.png`，并在实测亮点表中补充 `tier-ui-mcp-bench` A/B 数据。

### Changed

- **阶段 B 视觉审查覆盖重要 3D 渲染/光追成片验收，并细化模型分工。** 在 `SKILL.md`（保持 70 行）与 `ui-playbook.md` 中明确重要 3D 场景/光追成片的打光、材质质感与多机位构图同样纳入阶段 B `visual_reviewer` 验收（纯 3D 打光/材质验收可直接使用 `codex` / `gpt-6.3-astra` High，无需额外消耗 Claude；网页/HUD 高审美定稿仍推荐三家族错开），且超过 3 行的调光/材质改动应整理清单交由 `builder` 实施，避免主会话大段直改代码。
- **升级 GitHub Actions 官方动作至 Node 24 原生版本。** `.github/workflows/ci.yml` 的 Windows 与 Linux 矩阵统一由 `actions/checkout@v4` / `actions/setup-node@v4` 升至 `@v7`，消除 GitHub Actions Node 20 运行时废弃告警。

### Fixed

- **遥测解析器支持缺省 `clientRequestId` 时的 `taskId` 与标题兜底配对。** `evals/scripts/extract-transcript-metrics.mjs` 现可在父线程调用 `delegate_task` 未传 `clientRequestId` 时，自动从工具输出 JSON 绑定服务端生成的 `taskId`（日志截断时回退按唤醒标题配对），准确统计全部委派的完成状态与 `wallSec` 耗时，并补充单元测试。

## [1.2.0] - 2026-12-13

### Added

- **UI 审美视觉原型优先（Prototype-First Golden Page）与场景化技能路由（#4）。** 阶段 A 拆分为 `模板 A-Proto`（从零建站、Golden Page 与核心视觉页允许 `designer` 在限定原型路径直接落地可渲染视觉原型与真实 Token CSS，具备无头浏览器时交接前必跑 `1440×900` / `390×844` 双端截图自检零溢出与无遮挡，定稿后交 `builder` 工程化）与 `模板 A1`（常规改版只读规范）；补充长线程里程碑切片护栏（每完成独立提交里程碑建议 `/compact` 或开新线程，防止主线程上下文膨胀后退化为大段直改 CSS）。明确按产品类型路由 UI 技能（品牌官网/营销页优先 `design-taste-frontend`，3D 展厅 HUD/配置器/仪表盘/精密控制台优先 `ui-ux-pro-max` + `design-system`），并在模板中前置风格锚点、每屏视觉主体、量化排版、精密控件交互与 Anti-Slop 禁令。
- **领域只读 MCP（Three.js / WebGPU / TSL）全链路透传护栏（#4）。** 在 `SKILL.md`（保持 70 行）、`task-templates.md` 与 `ui-playbook.md` 中新增 `领域 MCP` 必填透传项，要求 Three.js / R3F / WebGL / WebGPU / TSL 任务优先调用本机 `threejsresources` MCP（`threejs_search_guides` / `threejs_get_guide` / `threejs_get_code_snippet` / `threejs_convert_glsl_to_tsl`），减少冗余 `web_search` 盲探，并在静态审查模板中明确其只读核验白名单。
- **UI 审美与领域 MCP 脱敏回归基准套件（`evals/tier-ui-mcp-bench/`）。** 新增合成暗场 3D 配置器（`U01`，含 6 处植入 P1 视觉缺陷）与 Three.js r187 WebGPU/TSL 迁移（`M01`）基准题、零依赖离线评分与 A/B 对比脚本 `evals/scripts/score-ui-mcp-bench.mjs`、实测基线/处理组样例预测与单元测试 `evals/tests/tier-ui-mcp.test.mjs`，并接入 Windows + Linux 双矩阵 CI。

### Changed

- **强化阶段 B 视觉审美审查与独立视觉精修轮次（#4）。** 从零建站、Golden Page 与重大改版默认执行阶段 B 双端（`1440px` / `390px`）截图审查；明显 AI 模板感、胶囊套胶囊/多高亮竞争焦点、参数滑杆缺乏精密控制或原型质感显著脱节可直接判 `P1`；为视觉发现设立独立 1 轮视觉精修（Polish）+ 复截复核预算，不挤占代码审查修复轮次；推荐通过 `~/.t3/agent-teams.json` 配成三家族错开（定调 Gemini / 实施 Codex / 审图第三家族如 Claude），审图与 `builder` 同家族时由主会话对照定稿图复核质感还原度。

### Fixed

- **遥测解析器兼容单下划线 `mcp_t3-code_*` 前缀与延迟 `tool_call` 包装。** `evals/scripts/extract-transcript-metrics.mjs` 现可准确归一化 Antigravity 新版日志中的 `mcp_t3-code_delegate_task`、`mcp_t3-code_orchestrator_capabilities`、`mcp_t3-code_task_status` 及 `mcp_t3-code_tool_call`（如 `t3_thread_read` / `task_cancel`），消除真实线程统计漏计，并补充单元测试。

## [1.1.0] - 2026-12-12

### Added

- **跨平台 GitHub Actions CI（`.github/workflows/ci.yml`）。** 在 `windows-latest` 与 `ubuntu-latest` 双矩阵自动运行 PowerShell AST、`bash -n`、LF 换行、`SKILL.md ≤ 70` 行、SVG XML、Draft-07 Schema、Node vs Python 3 解析器一致性、安装器预演、Markdown 相对链接校验及全部 26 项 `evals` 单元测试。
- **零依赖真机评测与遥测骨架（`evals/`）。** 新增 `evals/scripts/extract-transcript-metrics.mjs`（解析真实 Antigravity / T3 Code `transcript.jsonl` / `transcript_full.jsonl`，支持 token/缓存命中率/峰值上下文、活跃耗时、全后端父子委派墙钟自动配对、合法大结果 `task_status` 与违规轮询区分、编排纪律与 `SKILL.md` 预算及 `--compare` A/B 对比）、`evals/scripts/build-golden-pr-pack.mjs`（只读扫描真实 Git 仓修复对并通过 `git archive` + 内置 POSIX/PAX tar 解包导出零 `.git` 历史泄漏的盲测快照与隔离答案区）、5 题 Tier R 烟雾集 `evals/tier-r-review-bench/`、4 题多文件高难度 **Tier R-Hard** 审查基准集 `evals/tier-r-hard-bench/`、`evals/scripts/score-review-bench.mjs`（支持 `R` / `R-Hard` / `Golden-PR` 与多文件 `anchors` 匹配）、26 项 `node:test` 测试、`evals/BENCHMARKS.md` 脱敏实测汇总与 `evals/README.md`。
- **拆分实施前 UI 定调与实施后视觉审美审查。** `designer` 负责定调，独立的 `visual_reviewer` 默认用 `codex` / `gpt-6.3-astra`（High，`modes.deep` 为 XHigh）做跨家族视觉审美审查。Schema 与 PowerShell、Node、Python 三个解析引擎扩至七个角色。`ui-playbook.md` 增加读图停止条件与基于画面证据的反 AI 模板感检查线索。
- **四层外部模型配置。** 依次合并内置默认值、`~/.t3/agent-teams.json`（支持 `T3_AGENT_TEAMS_CONFIG`）、仓库项目配置与本地个人配置。新增 `skills/agent-teams/schemas/models.schema.json` 和 `resolve-models.ps1` / `.sh`，支持跨 provider 选项隔离、场景档位展开、只读 `-Check` / `--check`、默认保留已有文件的 `-Init` / `--init`、仓库覆写审批标记及可信用户配置的预授权 `fallbacks`。`install.ps1` / `.sh` 提供 `-InitConfig` / `--init-config`，遵守预演且始终保留现有配置。技能主文件保持 70 行。
- **复杂/高风险方案前置对抗审查（Plan Critic Gate）。** 经 Neon XHigh 推演的复杂/高风险实施方案，或涉及跨 ≥2 核心模块、公共 API 或协议变更、持久化或对外 Schema 变更、并发状态机、鉴权安全、多路 `worktree` 切片契约，或用户明确要求审方案时，实施前派发 `gpt-6.2-astra` 做跨家族对抗审查（默认 `high`，核心并发/安全/大型重构升 `xhigh`，6–10 次只读调用预算）。Codex 主会话自拟方案则改派 Neon XHigh。调研后收敛为明确局部 S 级、常规单模块 M 级或纯只读结论且未命中其他条件时，默认跳过。主会话逐条实证仲裁并原地修订实施简报，严格上限 1 轮。方案前置审独立于实施后代码审查及其修复和复审预算。无论是否触发前置审，涉及破坏性改动、公共 API 变更、持久化或对外 Schema 变更、引入重型依赖或实质路线分歧时，实施前均须先用 3–5 行核心结论向用户确认方向。新增 `task-templates.md` 第 2 节模板，并同步更新 `SKILL.md`（保持 70 行）、双语预设、README 与双主题架构图 SVG。
- **深度审查收敛护栏**：明确核心待审文件，排除无关生成物、大体积快照或样本、锁文件和 `node_modules`。审查者批量执行只读命令，在 10–15 次工具调用内汇报，并忽略本地全局或第三方的 `code-review` 等外部审查技能。
- **跨平台幂等 CodeGraph 预检脚本（`skills/agent-teams/scripts/ensure-codegraph.ps1` / `ensure-codegraph.sh`）**：自动识别 Git 根路径及索引目录（支持 `CODEGRAPH_DIR` 与 WSL `.codegraph-wsl`），先用 `git check-ignore` 与本地 `git info/exclude`（拒绝符号链接）保证排除生效，再非交互执行 `codegraph init --yes --local-only`（禁用无 watch 时的自动 Git hooks 写入，支持 `-Sync` / `--sync` 与 `-DryRun` / `--dry-run`），以 `codegraph.db` 及已索引文件数校验真实就绪状态，确保 `git status`、Git hooks 与工作树零污染。
- **模板必填 `CodeGraph:` 交接字段**：在 `skills/agent-teams/references/task-templates.md` 的全部 7 套模板（调研、方案前置对抗审查、原子实施、三类代码审查与定向 P0/P1 修复）中统一新增必填 `CodeGraph:` 状态字段，明确区分 `shared` 与 `worktree` 隔离边界，并约定 MCP 截断时直接降级只读 CLI（`codegraph explore / node / callers / impact / affected`）。

### Changed

- **为审查模板增加 CodeGraph 内联引用剪枝护栏。** 在 `task-templates.md` 方案前置审与三类代码审查模板中要求先据 `codegraph explore` 内联引用行排除明显低风险依赖，仅对疑似 P0/P1 文件展开读取，避免图谱全量展开导致 `read_file` 与 token 膨胀。
- **更新逻辑与方案审查者（`logic_reviewer`）的 Layer 0 默认模型。** 改用 `codex` / `gpt-6.3-astra`（保持默认 `xhigh`、`plan_critique: high`、`plan_critique_high_risk: xhigh`、`code_review_max: max`）。同步更新跨平台解析脚本、`SKILL.md`（保持 70 行）、任务模板、双语预设与双语 README；默认阵容由 2 个模型（`gemini-4-neon`、`gpt-6.3-astra`）承担 7 个角色。
- **细化实施者前提冲突停手边界。** 在 `SKILL.md` 与 `task-templates.md` 明确区分语义/契约/范围/编译报错冲突（立即停手回报）与纯行号/空行偏移（同文件可唯一按内容定位时继续并在回报中注明真实行号），减少非实质偏移造成的无效委派往返。
- **更新全局审查者（`global_reviewer`）的 Layer 0 默认档位。** `antigravity` / `gemini-4-neon` 改为默认 `high`，高风险核心架构/并发/安全或复杂重构用 `modes.deep`（`xhigh`）。`models.schema.json` 复用 `deepRole` 定义，并同步更新跨平台解析脚本、`SKILL.md`（保持 70 行）、任务模板、双语预设、双语 README 与双主题 SVG。
- **更新原子实施者（`builder`）的 Layer 0 默认值。** 改用 `codex` / `gpt-6.3-astra`，默认档位为 `high`，疑难编码（`modes.hard_coding`）为 `xhigh`。同步更新跨平台解析脚本、`SKILL.md`（保持 70 行）、任务模板、UI 手册、双语预设、双语 README 和双主题 SVG。默认阵容由 3 个模型承担 7 个角色。
- **细分 `gpt-6.2-astra` 审查档位**：M 级与常规 L 级默认使用 `xhigh`，仅 L 级高风险核心并发或安全审查最高可升至 `max`。同步更新 `SKILL.md`、`task-templates.md`、`presets/gemini-gpt-default.md`、双语 README 与双主题架构图 SVG。
- **强化 `SKILL.md` CodeGraph 预检触发时机**：将 CodeGraph 预检提拔至「T3 Code 委派协议」顶部，移除容易误伤架构评审的“非纯只读开发任务”豁免口，改为代码仓库首次委派前必跑、M/L 级审查前必跑 `-Sync` / `--sync`（主文件保持 ≤ 70 行）。
- **安装器自动对齐全局 CodeGraph 规则冲突**：`scripts/install.ps1` 与 `scripts/install.sh` 在运行 `codegraph install` 后，通过独立行标记匹配与原子替换（兼容 `CLAUDE_CONFIG_DIR` / `CODEX_HOME`、`node` 优先 / `perl` 兜底、保留原编码与 BOM），幂等修正 `GEMINI.md`、`CLAUDE.md`、`AGENTS.md` 中 `<!-- CODEGRAPH_START -->` 块内的无条件跳过语句，允许 `$agent-teams` 等工作流技能通过本地 `info/exclude` 授权初始化。
- **明确 M/L 级审查门槛**：M 级限于单包/单模块。跨 ≥2 个包/核心模块、合并多路并行切片/Wave、改公共 API/协议/配置/契约/生成器/安全敏感/脱敏或鉴权边界、涉及核心架构或复杂重构、用户要求全面审查，任一情况均强制 L 级双盲审查，禁止降判为 M。Codex 主会话单线直接实施 M 级改动时，在 Astra XHigh 之外并行补 Neon XHigh 跨家族盲审（同步更新 `presets/custom-models.md` 与双语文档）。
- **细化审查工具调用预算**：`task-templates.md` 的三套代码审查模板与双语 README 均明确优先核实疑似 P0/P1 阻断项，已确认低影响的 P2 顺手记录或标为「待证」，不再追加检索轮次。

### Fixed

- 修复 `ensure-codegraph.ps1` / `ensure-codegraph.sh` 在索引文件数达到 1,000（含千位分隔符）或状态输出包含 ANSI 颜色转义序列时误报 `status_unverified`。

## [1.0.0] - 2026-12-08

### Added

- **多模型异构编排技能（`skills/agent-teams/SKILL.md`）**：
  - 建立三模型五角色默认预设：主会话 `Gemini 4 Neon High` 负责编排、上下文隔离、轻量 UI 定调与仲裁；只读调研与方案思考者 `Gemini 4 Neon High / XHigh` 负责大仓库探索与复杂方案推演；纯代码原子实施者 `Codex gpt-6.2-sol High`（仅疑难底层编码升 `Max`，不使用 `XHigh`）专注编码、定向修复与门禁验证；`Codex gpt-6.2-astra Max` 与 `Gemini 4 Neon XHigh` 负责深度逻辑与跨家族全局审查。
  - 建立五项上下文防衰减机制：三档探索/思考/实施分流（明确局部直达 Sol、陌生大仓派 Neon High、未明架构派 Neon XHigh）、代码证据锚定与 Sol 前提冲突即停护栏、原子切片与 `worktree` 并发上限（最多 3 路及本地原子提交交接契约）、实施任务确定性门禁先行、以及 S / M / L 分级审查与 P0/P1 修复收敛上限（最多 1 轮自动修复 + 1 轮增量复审）。
  - 加入高影响方案的写码前用户确认门（破坏性改动、公共 API/数据结构变更、重型依赖或多路线架构取舍前先用 3–5 行摘要确认）。
  - 加入两层子 Agent 防挂起与防卡死协议：非交互命令与退出边界、同错 2 次 / A–B 循环自熔断、以及不违背 T3 异步唤醒原则的单次 `t3_thread_read` 诊断 + `task_cancel` 剪枝重启 SOP。
- **CodeGraph 默认代码分析集成**：
  - 将轻量本地 Tree-sitter 代码图谱 `@colbymchenry/codegraph`（MIT）设为只读调研默认工具，优先使用 `codegraph_explore` MCP 与只读 CLI（`explore / node / callers / impact / affected`），强制回报上下游影响半径，未索引或不可用时优雅降级。
  - 非纯只读开发任务派发调研前，支持主会话自动在项目根目录执行 `codegraph init` 并将 `.codegraph/` 写入 `git rev-parse --git-path info/exclude` 本地排除文件，不污染 `git status` 与团队 `.gitignore`；支持大改后通过 `codegraph sync` 刷新索引。
- **按需参考手册与模型预设**：
  - 新增 `skills/agent-teams/references/task-templates.md`，提供调研思考、原子实施、逻辑深审、全局审查、抗锚定串行复审、定向 P0/P1 修复 6 套模板及主会话仲裁与卡死处置细则。
  - 新增 `skills/agent-teams/references/ui-playbook.md`，提供 Golden Page First 流程、两阶段无状态 UI 设计/审计隔离机制（重型 UI 技能仅在设计子任务内按需加载）、聊天贴图与本地路径分流规范、验收清单及 11 个 UI 参考资源索引。
  - 新增 `presets/gemini-gpt-default.md` 与 `presets/custom-models.md` 中英双语模型预设与替换指南。
- **跨平台安全安装器与双语开源文档**：
  - 新增 `scripts/install.ps1`（Windows PowerShell 5.1 / 7）与 `scripts/install.sh`（macOS / Linux），默认自动配置 CodeGraph（支持 `-SkipCodeGraph` / `--skip-codegraph` 跳过）、支持 `-DryRun` / `--dry-run` 全量冲突预检、支持自定义目标路径与 `t3-antigravity` 自动发现。
  - Windows 安装器默认采用 `-Mode Auto`（`gemini` 与 `t3-antigravity` 自动使用真实目录 Copy 以避开 Antigravity 跳过 Junction 限制，`claude` / `codex` / `agents` 使用 Junction，同一物理目录合并时 Copy 优先），并将 `-Force` / `--force` 备份存放至目标父目录外的同级 `<parent>-backup/` 目录，避免重复扫描 `SKILL.md`。
  - 新增中英双语 `README.md`、`README.zh-CN.md`、`.gitattributes`（锁定 `*.sh` 为 LF）、`.gitignore` 与 MIT `LICENSE`。

[Unreleased]: https://github.com/Innovgame/t3-agent-teams/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/Innovgame/t3-agent-teams/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/Innovgame/t3-agent-teams/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/Innovgame/t3-agent-teams/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Innovgame/t3-agent-teams/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Innovgame/t3-agent-teams/releases/tag/v1.0.0
