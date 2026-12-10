<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-mark-dark.svg" />
    <img alt="t3-agent-teams 标志" src="assets/logo-mark-light.svg" width="96" height="96" />
  </picture>
</p>

<h1 align="center">t3-agent-teams</h1>
<h3 align="center">
  面向 T3 Code 的多模型异构智能体编排技能。<br />
  短上下文纯编码、CodeGraph 证据锚定、跨家族并行双盲审与防卡死自熔断。
</h3>

<p align="center">
  <a href="README.md">English</a>
  ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/Innovgame/t3-agent-teams/tags"><img alt="version" src="https://img.shields.io/github/v/tag/Innovgame/t3-agent-teams?color=0891b2&label=version"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/github/license/Innovgame/t3-agent-teams?color=141518"></a>
  <a href="skills/agent-teams/SKILL.md"><img alt="harness" src="https://img.shields.io/badge/harness-T3%20Code-0ea5e9"></a>
  <a href="https://www.npmjs.com/package/@colbymchenry/codegraph"><img alt="codegraph" src="https://img.shields.io/badge/codegraph-MIT-22c55e"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/workflow-dark.svg" />
    <img alt="t3-agent-teams 编排架构图，含主控 Neon High、可选只读思考者 Neon High/XHigh、纯写码 Sol High，以及 Astra（默认 XHigh，仅 L 级高风险核心并发或安全审查最高升 Max）与 Neon XHigh 的分级双盲审" src="assets/workflow-light.svg" />
  </picture>
</p>

```powershell
# Windows（PowerShell 5.1 / 7）—— 自动安装技能并配置 CodeGraph
git clone https://github.com/Innovgame/t3-agent-teams.git
pwsh -File .\t3-agent-teams\scripts\install.ps1
```

```bash
# macOS / Linux —— 自动安装技能并配置 CodeGraph
git clone https://github.com/Innovgame/t3-agent-teams.git
bash ./t3-agent-teams/scripts/install.sh
```

内置技能主文件 [SKILL.md](skills/agent-teams/SKILL.md) 精炼控制在 69 行以节省常驻上下文，任务摘要与对外输出自动跟随用户当前对话语言。

## 目录

1. [为什么用 t3-agent-teams](#为什么用-t3-agent-teams)
2. [默认模型分工](#默认模型分工)
3. [五项上下文防衰减机制](#五项上下文防衰减机制)
4. [分级审查与防卡死协议](#分级审查与防卡死协议)
5. [安装与快速开始](#安装与快速开始)
6. [自定义模型预设](#自定义模型预设)
7. [文档索引](#文档索引)
8. [许可与致谢](#许可与致谢)
9. [参与贡献](#参与贡献)

## 为什么用 t3-agent-teams

- **思考与写码彻底分离。** Gemini 4 Neon 负责长上下文编排、大仓库只读调研和复杂方案推演；Codex `gpt-6.2-sol` 只吃零歧义的施工简报，专注写代码、定向修复和确定性门禁验证。
- **消除长会话上下文衰减。** 陌生大仓探索、重型 UI 技能加载与代码审查全都在用完即弃的全新子会话中执行，主会话和编码子任务始终停留在推理最敏锐的短上下文区间。
- **CodeGraph 证据锚定交接。** 只读调研默认使用轻量本地 Tree-sitter 知识图谱（`@colbymchenry/codegraph`，MIT），仅暴露单一 `codegraph_explore` MCP 工具零 schema 膨胀，把每个接口、调用链和影响半径锚定到真实 `file:line`。
- **正交跨家族并行双盲审。** L 级改动由 Astra（逻辑/竞态/安全）与 `Neon XHigh`（规格/架构/跨模块契约）并行独立盲审。Astra 默认使用 `xhigh`，仅 L 级高风险核心并发或安全审查最高可升至 `max`。

## 默认模型分工

默认预设由三个模型承担五个专业角色：

| 角色 | 提供方 | 模型与档位 | 职责 |
| --- | --- | --- | --- |
| **主编排与仲裁** | `antigravity` | `gemini-4-neon` · `high` | 吸收对话与参考压缩简报、高影响方案向用户确认、合回 worktree 并仲裁审查发现。 |
| **只读调研与方案思考者** | `antigravity` | `gemini-4-neon` · `high` / `xhigh` | 配合 CodeGraph 梳理陌生大仓（`high`），或在需求未明、复杂架构权衡与跨模块深层根因时厘清方案与接口边界（`xhigh`）。 |
| **原子实施者（纯写码）** | `codex` | `gpt-6.2-sol` · `high`（疑难升 `max`） | 按已厘清的施工简报写代码、定向修 P0/P1 并跑通确定性门禁。绝不使用 `xhigh`。 |
| **深度逻辑审查者** | `codex` | `gpt-6.2-astra` · 默认 `xhigh`，仅 L 级高风险核心并发或安全审查最高升 `max` | 全新只读短上下文，查逻辑缺陷、边界条件、并发/状态竞态、安全、性能与测试缺口。 |
| **跨模型家族全局审查者** | `antigravity` | `gemini-4-neon` · `xhigh` | 全新只读上下文，查规格遗漏或偏离、跨模块隐式契约、架构一致性、过度设计与 UI/文档同步。 |

- **多顶层兼容：** Claude 顶层会话同样委派 Sol 实施代码；Codex 顶层会话可直接完成单线实施，并按需派生 Sol `worktree` 处理独立并行模块。
- **UI 上下文隔离：** 任意主会话直接定调局部样式、交互态补齐及沿用锁定 Token / 冻结 Golden Page 的页面后交给 Sol 写码；从零建站、Golden Page 定调、重大改版、新视觉方向或需加载可选重型 UI 技能（`design-taste-frontend` / `ui-ux-pro-max`）的任务，委派全新只读 Neon `role: "design"` 子任务（默认 `high`，多页设计系统/深度改版 `xhigh`），仅回传 40–60 行锚定仓库变量的硬约束规范；渲染后可选视觉审查另起独立任务并在用户浏览器授权范围内执行。详见 [UI 编排手册](skills/agent-teams/references/ui-playbook.md)。

## 五项上下文防衰减机制

1. **三档探索、思考与实施分流。**
   - **明确且局部：** Neon High 主会话直接写简报交给 Sol High，零多余跳转。
   - **陌生大仓库或长日志：** 派发全新只读 Neon High（`role: "research"`、`isolation: "shared"`）配合 CodeGraph 产出文件地图与影响半径。
   - **需求未明、复杂架构权衡或跨模块深层根因：** 升档 Neon XHigh 厘清方案与接口边界；若涉及破坏性改动、公共 API/数据结构变更、引入重型依赖或多条架构路线取舍，派发写码前先用 3–5 行核心结论向用户确认方向。
2. **代码证据锚定与前提冲突即停。**
   - 调研与方案中的每个符号、接口和依赖都必须引用实际读过的 `file:line` 或已核实的 CodeGraph 输出；未核实假设标为 `待证` 留在主会话，禁止作为既定事实传给实施者。
   - 若源码或编译/类型检查报错与简报前提冲突，Sol 首次发现即停手并回报冲突前提与具体证据，禁止猜测或绕路硬凑。
3. **零污染 CodeGraph 强制预检与交接。**
   - 任意代码仓库首次派发 `delegate_task` 前（含纯只读架构评估、实施与审查），主会话先执行内置的 [ensure-codegraph.ps1](skills/agent-teams/scripts/ensure-codegraph.ps1) / [ensure-codegraph.sh](skills/agent-teams/scripts/ensure-codegraph.sh)：**先写入**本仓本地排除文件（`git rev-parse --git-path info/exclude`）再非交互执行 `codegraph init --yes --local-only`（并禁用无 watch 时的自动 Git hooks 写入），彻底不污染 `git status`、`git diff`、Git hooks 与团队 `.gitignore`。派发 M/L 级审查前执行 `-Sync` / `--sync`，并将状态填入模板必填 `CodeGraph:` 字段；子任务优先用 `codegraph_explore` MCP，宿主因工具预算截断未加载 MCP 时直接走只读 CLI（`explore / node / callers / impact / affected`）。
4. **原子切片与 `worktree` 交接契约。**
   - 互不冲突的独立模块可用 `isolation: "worktree"` 并行 2–3 路（上限 3 路）；各 `worktree` 实施者跑通门禁后在各自 worktree 生成本地原子提交并回报 `branch + commit SHA`（禁止 push），主会话按依赖顺序合回主工作区、解决冲突并验证组合门禁。
5. **实施门禁先行与有界修复收敛。**
   - 每个实施切片交付前必须跑通项目适用的 `build`、`typecheck`、`lint`、`test`（单独的只读审查将已有门禁失败随发现一并回报）。
   - 1–3 行微修由主会话直接完成；已确认 P0/P1 交由全新短上下文 Sol 定向修复（默认 `high`，疑难升 `max`）。总上限严格锁在 **1 轮自动修复 + 1 轮增量复审**。

## 分级审查与防卡死协议

### S / M / L 审查路由

| 级别 | 适用场景 | 审查方式 |
| --- | --- | --- |
| **S** | 单文件小修、微小局部调整 | 主会话直接核对原始 diff 与门禁结果，不派审查子任务。 |
| **M** | 单包/单模块内的常规功能、多文件局部改动或中等缺陷修复 | 一次全新的 Astra XHigh 只读审查，由主会话仲裁；Codex 主会话单线直接实施时，并行补一位 Neon XHigh 跨家族盲审。 |
| **L** | 命中任一即强制 L 级（禁降判为 M）：跨 ≥2 个包/核心模块、合并多路并行切片/Wave、改公共 API/协议/配置/契约/生成器/安全敏感/脱敏或鉴权边界、核心架构、复杂重构或用户要求全面审查 | Astra（默认 XHigh，高风险核心并发/安全最高升 Max）与 Neon XHigh 各自接收相同规格和 diff，并行双盲审查。主会话去重、核实并分级。 |

若用户明确要求串行终审，可按需启用抗锚定串行复审（Neon XHigh 先读原始 diff 独立记录发现，再通过 `childThreadId` 或仓库外临时路径核验 Astra 报告）。

### 子 Agent 防呆与防卡死协议

- **非交互与退出边界：** 所有命令必须非交互且自带退出边界（如 `git --no-pager`，禁止无超时启动阻塞式 watch / dev server）。
- **同错 2 次自熔断：** 同一命令或同类门禁连续失败 2 次、或陷入 A–B 来回修改时立即停手，输出结构化阻塞报告（`已尝试方案 / 精确报错 / 根因假设 / 需主会话决策项`）。
- **不轮询排障 SOP：** 平时严格遵循 T3 Code 异步唤醒，禁止轮询 `task_status` 或用 `sleep`/定时器；仅在用户提示卡住或明显超时时，主会话单次 `t3_thread_read(..., view: "activity", limit: 6)` 诊断，确认 `Provider retry` 假死或死循环后立即 `task_cancel`，收紧范围新建 `delegate_task` 重跑。
- **深度审查收敛护栏：** Astra 在 M 级与常规 L 级默认使用 `xhigh`，仅 L 级高风险核心并发或安全审查最高可升至 `max`。主会话为每位审查者列出核心待审文件，并显式排除无关生成物、大体积快照或样本、锁文件和 `node_modules`。审查者批量执行只读命令，忽略本地全局或第三方的 `code-review` 等外部审查技能，在 10–15 次工具调用内汇报。优先将调用预算用于核实疑似 P0/P1 阻断项，已确认为低影响的 P2 顺手记录或标为「待证」，不再为其追加工具轮次。

## 安装与快速开始

建议先用预演模式核对计划，再执行正式安装：

```powershell
# Windows（PowerShell 5.1 / 7）
pwsh -File .\scripts\install.ps1 -DryRun
pwsh -File .\scripts\install.ps1
```

```bash
# macOS / Linux
bash ./scripts/install.sh --dry-run
bash ./scripts/install.sh
```

| 参数（PowerShell / Bash） | 说明 |
| --- | --- |
| `-Targets` / `--targets` | 逗号分隔目标：`gemini`、`claude`、`codex`、`agents`（默认全选），及可选 `t3-antigravity`。 |
| `-Destination` / `--dest` | 自定义目标路径；未同时传命名目标时仅安装到指定路径。 |
| `-Mode` / `--mode` | `Auto`（默认）、`Link` 或 `Copy`。 |
| `-Force` / `--force` | 将已有目录或其他链接移到扫描目录外备份后再替换。 |
| `-DryRun` / `--dry-run` | 全量冲突预检并打印计划，不写文件也不调用 npm。 |
| `-SkipCodeGraph` / `--skip-codegraph` | 仅安装技能文件，跳过 `@colbymchenry/codegraph` 自动配置。 |

### 目标路径与 Windows Antigravity 说明

| 目标 | 安装路径 | Windows `-Mode Auto` |
| --- | --- | --- |
| `gemini` | `~/.gemini/config/skills/agent-teams` | `Copy`（真实目录） |
| `t3-antigravity` | `~/.t3/userdata/providers/antigravity/<id>/config/skills/agent-teams` | `Copy`（真实目录） |
| `claude` | `~/.claude/skills/agent-teams` | `Link`（目录联接） |
| `codex` | `~/.codex/skills/agent-teams` | `Link`（目录联接） |
| `agents` | `~/.agents/skills/agent-teams` | `Link`（目录联接） |

- **为什么 Windows `Auto` 对 Antigravity 目标使用 Copy：** Windows 上 Antigravity 的技能扫描器会静默跳过 `config/skills/` 下的目录联接（`ReparsePoint`）。macOS / Linux 上 `--mode auto` 默认使用符号链接。
- **扫描外安全备份：** 使用 `-Force` / `--force` 时，旧目录会被加上时间戳移至目标父目录外的同级 `<parent>-backup/`（默认目标即 `../skills-backup/`；文件系统根目录下为 `.agent-teams-backup/`），避免智能体重复扫描旧版 `SKILL.md`。
- **全局 CodeGraph 规则自动对齐：** 未传 `-SkipCodeGraph` / `--skip-codegraph` 时，安装器在运行 `codegraph install` 后会以原子替换方式仅更新 `~/.gemini/GEMINI.md`、`CLAUDE.md`（兼容 `CLAUDE_CONFIG_DIR`）与 `AGENTS.md`（兼容 `CODEX_HOME`）中 `<!-- CODEGRAPH_START --> ... <!-- CODEGRAPH_END -->` 块内的无条件跳过语句，保留原有符号链接、文件权限与 UTF-8 BOM，不改动用户其他规则。v1.0.0 老用户重跑一次安装器即可自动完成对齐（`Copy` 目标如默认 Windows `gemini` / `t3-antigravity` 需加 `-Force` / `--force`，旧目录会先移至扫描外备份目录）。
- **T3 Code 注册 CodeGraph MCP：** 在 T3 Code MCP 设置或通过 `t3_mcp_server_update` 注册 `codegraph`，命令填 `codegraph`、参数填 `serve --mcp --no-telemetry`（Windows 上通过 npm 安装后也可用 `node` 直启 `npm prefix -g` 下的 `node_modules/@colbymchenry/codegraph/npm-shim.js`）。

## 自定义模型预设

首次委派前先调用 `orchestrator_capabilities` 核对可用提供方与选项，随后可自由将五个角色映射到你手头的任意模型，同时保留短上下文隔离、证据锚定与互不冲突的写入边界。

- [默认 T3 Code 预设](presets/gemini-gpt-default.md)
- [自定义模型映射指南](presets/custom-models.md)

## 文档索引

- [核心编排技能（`SKILL.md`）](skills/agent-teams/SKILL.md)
- [任务委派、审查与卡死处置模板](skills/agent-teams/references/task-templates.md)
- [UI 与建站多智能体编排手册](skills/agent-teams/references/ui-playbook.md)
- [默认模型预设](presets/gemini-gpt-default.md)
- [自定义模型指南](presets/custom-models.md)
- [更新日志（CHANGELOG）](CHANGELOG.md)

## 许可与致谢

- 本项目基于 [MIT 许可证](LICENSE) 开源。
- 设计参考与致谢：
  - [obra/superpowers](https://github.com/obra/superpowers) —— 技能驱动的工程纪律与两阶段审查。
  - [EveryInc/compound-engineering-plugin](https://github.com/EveryInc/compound-engineering-plugin) —— 并行多视角专业审查。
  - [code-yeongyu/oh-my-openagent](https://github.com/code-yeongyu/oh-my-openagent) —— 多模型异构角色路由。
  - [github/spec-kit](https://github.com/github/spec-kit) —— 规格与验收标准先行。
  - [gsd-build/get-shit-done](https://github.com/gsd-build/get-shit-done) —— 抗上下文衰减的原子阶段编排。
  - [colbymchenry/codegraph](https://github.com/colbymchenry/codegraph) —— 轻量本地 Tree-sitter 代码知识图谱（MIT）。

## 参与贡献

欢迎提交 Issue 和 Pull Request。提交前请确认 PowerShell 5.1 AST 零报错、`bash -n` 通过、全部 `*.sh` 脚本（`scripts/install.sh` 与 `skills/agent-teams/scripts/ensure-codegraph.sh`）保持 LF 行尾，且全仓 Markdown 相对链接有效。

| 路径 | 职责 |
| --- | --- |
| `skills/agent-teams/SKILL.md` | 精炼核心编排技能（控制在 70 行内） |
| `skills/agent-teams/references/` | 按需加载的任务、审查、排障 SOP 与 UI 手册 |
| `skills/agent-teams/scripts/` | 幂等跨平台 CodeGraph 预检脚本（`ensure-codegraph.ps1` / `.sh`） |
| `presets/` | 默认 T3 Code 预设与自定义模型替换指南 |
| `scripts/` | 支持自动配置 CodeGraph 的跨平台安装器 |
| `assets/` | 深浅自适应 SVG 标志、应用图标与架构流程图 |

---

t3-agent-teams © 2026 t3-agent-teams contributors
