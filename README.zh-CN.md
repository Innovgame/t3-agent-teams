<img src="assets/icon.svg" width="64" height="64" alt="t3-agent-teams">

# t3-agent-teams

[English](README.md) | [简体中文](README.zh-CN.md)

面向 T3 Code 开发任务的 Agent Skill。主会话将需求和仓库证据压缩成简短的任务简报，为实施者限定改动范围，再按风险将通过验证的 diff 交给全新上下文中的审查者。

```mermaid
flowchart LR
    A["需求与仓库上下文"] --> B["Neon High 主会话"]
    B -->|明确且局部| C["Sol High 编码、修复并运行门禁"]
    B -->|大仓库或长日志| R["Neon High 用 CodeGraph 只读调研"]
    B -->|需求未明、复杂架构或深层根因| X["Neon XHigh 只读使用 CodeGraph 和代码证据厘清方案"]
    R --> P["主会话确认方案与接口"]
    X --> P
    P --> C
    C -->|源码或诊断与简报前提冲突| J["立即停手并向主会话回报证据"]
    C -->|门禁通过| D["集成并运行确定性门禁"]
    D --> E["S 级由主会话复核"]
    D --> F["M 级由 Astra Max 审查"]
    D --> G["L 级由 Astra Max 与 Neon XHigh 并行审查"]
    E --> H["主会话核实、分级并收口"]
    F --> H
    G --> H
```

## 默认模型预设

默认预设用三种模型承担五个角色。

| 角色 | Provider | 模型与档位 | 职责 |
| --- | --- | --- | --- |
| 主编排、上下文隔离、UI 定调与仲裁 | `antigravity` | `gemini-4-neon` · `high` | 将对话、探索结论和参考图压缩成任务简报。负责 UI 定调、集成改动和核实审查发现。 |
| 原子实施者 | `codex` | `gpt-6.2-sol` · 默认 `high`，仅疑难编码用 `max` | 按已厘清且无歧义的简报和精确文件清单写代码、定向修复并运行确定性门禁。 |
| 只读调研与方案思考者 | `antigravity` | `gemini-4-neon` · 大仓库或长日志用 `high`，需求未明、复杂架构或深层根因用 `xhigh` | 在全新上下文中用 CodeGraph 梳理仓库，厘清方案和接口边界。为每个符号、接口及依赖提供代码证据。 |
| 深度逻辑审查者 | `codex` | `gpt-6.2-astra` · `max` | 在全新上下文中读取规格、diff 与改动文件，检查逻辑缺陷、边界条件、状态竞态、安全、性能和测试缺口。 |
| 跨模型家族全局审查者 | `antigravity` | `gemini-4-neon` · `xhigh` | 独立核查需求覆盖、模块间契约、架构一致性、过度设计以及 UI 或文档偏离。 |

Claude 主会话按原子实施者预设委派。Codex 主会话可直接完成单线实施，也可按同一预设委派独立模块，在 worktree 中并行处理。

各主会话直接处理局部样式、交互态补齐及沿用锁定仓库 Token 或定稿 Golden Page 的页面。从零建站、Golden Page 定调、重大改版以及需确立新视觉方向或加载重型 UI 技能的任务交给全新的 Neon 只读设计任务，使用共享工作树，重型 UI 技能仅在子任务中按需加载；门禁通过后，具备子任务可读截图或明确浏览器授权时可另建视觉审查任务。[UI 编排手册](skills/agent-teams/references/ui-playbook.md)

## 五项上下文防衰减机制

1. **探索、思考与实施分开。** 按需求清晰度和调研范围选择路径。

   - **明确且局部。** Neon High 主会话直接写简报交给 Sol High。
   - **陌生大仓库或长日志。** 新建 Neon High 只读调研任务，设置 `role: "research"` 与 `isolation: "shared"`。调研者用 CodeGraph 梳理代码和影响范围，主会话据此编写简报交给 Sol High。
   - **需求未明、复杂架构权衡或跨模块深层根因。** 沿用同一角色和隔离方式，改用 Neon XHigh 厘清方案与接口边界。涉及破坏性改动、公共 API/数据结构变更、引入新重型依赖或多条架构路线取舍时，派发实施前先用 3–5 行核心结论向用户确认；单一清晰路径由主会话确认后直接下发实施简报。
   - **CodeGraph 初始化与回退。** 非纯只读开发任务派发调研前，若根目录缺少索引且本机 `codegraph` 可用，主会话先在根目录执行 `codegraph init`。如需忽略 `.codegraph/`，将其追加至 `git rev-parse --git-path info/exclude` 所指的本地排除文件。已索引时优先用 `codegraph_explore`，也可用只读 CLI `codegraph explore / node / callers / impact / affected`（大改后纯 CLI 查询遇旧索引可先跑 `codegraph sync`）。工具不可用或未索引时，定向检索并读取文件。
   - **交接依据代码证据。** 调研和方案中的每个符号、接口及依赖都引用实际读过的 `file:line` 或已核实的 CodeGraph 输出。未核实的假设标为 `待证`，禁止作为既定事实写入实施简报。
   - **简报前提冲突时立即停手。** 若源码或编译、类型检查报错与简报前提冲突，Sol 立即停手，向主会话回报冲突前提及具体证据。禁止猜测或绕过冲突。

2. **按独立改动切片。** 每个实施者接收一个可验证的结果和明确负责的文件。共享可用提交基线的独立切片可分给两个或三个 `worktree` 子任务（各 `worktree` 实施者跑通门禁后生成本地原子提交并回报分支与 commit SHA，禁止推送；主会话按依赖顺序合回主工作区并解决冲突后再跑组合门禁），有依赖的改动按顺序实施。并行实施上限为三个。
3. **实施任务的确定性门禁先行。** 每个切片运行适用的构建、类型检查、lint 和测试，集成后再验证组合结果。门禁通过后启动实施审查。单独的审查将已有门禁失败和发现一并回报。
4. **按风险分级审查。** 依照下表走 S、M 或 L 级。全新审查者读取验收标准、原始 diff 与改动文件。盲审期间保持实施日志和同行审查结论隔离。
5. **自动修复仅用于实施任务。** 新 Sol 实施者只接收已确认的 P0/P1 问题、精确行号和修复验证命令。一至三行的小修由主会话完成。最多一轮自动修复和一轮增量复审。单独的审查始终只读。

## 审查路由

| 级别 | 适用范围 | 审查方式 |
| --- | --- | --- |
| **S** | 单文件小修或微小局部调整 | 主会话直接核对 diff 与门禁结果。 |
| **M** | 常规功能、多文件改动或中等缺陷修复 | 由全新的 Astra Max 做一次只读审查，主会话核实分级。 |
| **L** | 核心架构、复杂重构、安全敏感改动、大型多模块交付或用户要求全面审查 | Astra Max 与 Neon XHigh 各自独立并行盲审，由主会话去重和核实。 |

S/M/L 决定审查深度。实施切片和定向 P0/P1 修复的 `reasoningEffort` 只允许两个档位。默认用 `"high"`，复杂并发、分布式竞态或复杂底层算法等疑难编码才用 `"max"`。

两位审查者指出同一 P0/P1 缺陷时，主会话将其视为高置信发现。单方有具体证据时，核实所述行为后定级。过滤纯主观偏好。用户明确要求串行终审时，全新的 Neon XHigh 审查者先独立检查原始 diff 和规格，再逐条核验 Astra 的发现，并单列独立发现。见 [任务与审查模板](skills/agent-teams/references/task-templates.md)。

## 防挂起与剪枝重启

子任务使用有退出边界的非交互命令，在同一命令或同类门禁连续失败 2 次后立即熔断并回报阻塞。T3 按异步唤醒推进，禁止轮询、`sleep` 或定时器监控。仅在用户提示卡住或明显超时时，主会话用单次 `t3_thread_read` 查看活动记录，确认卡死后用 `task_cancel` 终止旧任务，收紧范围并新建 `delegate_task`。

## 快速开始

在本仓库的检出目录运行。安装器默认使用随仓库提供的 [技能文件](skills/agent-teams/SKILL.md)，并选择 Gemini、Claude、Codex 和共享 agents 四个目标。可按 T3 Code 的实际配置选择目标。

**Windows PowerShell**

```powershell
pwsh -NoProfile -File ./scripts/install.ps1 -DryRun
./scripts/install.ps1 -Targets codex,agents
./scripts/install.ps1 -Targets codex -Mode Copy -Force
./scripts/install.ps1 -Targets t3-antigravity -DryRun
./scripts/install.ps1 -Destination '~/.t3/userdata/providers/antigravity/PROVIDER_ID/config/skills/agent-teams' -Mode Copy
./scripts/install.ps1 -SkipCodeGraph
```

**macOS 和 Linux**

```bash
bash scripts/install.sh --dry-run
bash scripts/install.sh --targets codex,agents
bash scripts/install.sh --targets codex --mode copy --force
bash scripts/install.sh --targets t3-antigravity --dry-run
bash scripts/install.sh --dest "$HOME/.t3/userdata/providers/antigravity/PROVIDER_ID/config/skills/agent-teams"
bash scripts/install.sh --skip-codegraph
```

两个安装器默认在技能安装完成后配置 CodeGraph。PATH 中找不到 `codegraph` 时，用 npm 全局安装 `@colbymchenry/codegraph`。`gemini`、`claude` 和 `codex` 目标会为对应的独立 CLI 注册 CodeGraph。`t3-antigravity` 目标会为独立运行的 Antigravity 注册。只安装技能时，使用 `-SkipCodeGraph` 或 `--skip-codegraph`。

可用 PowerShell 的 `-Source` 或 Bash 的 `--source` 选择其他含 `SKILL.md` 的技能源目录。

自定义目标可传入 PowerShell 的 `-Destination` 路径数组，或在 Bash 中为每个完整目标路径传一次 `--dest`。同时安装到命名目标时，显式传入 `-Targets` 或 `--targets`。`t3-antigravity` 需显式选择，安装器会发现 T3 Code 中已有的独立 Antigravity provider `config` 目录，并为每个目录使用下表中的技能路径。

| 目标 | 安装路径 |
| --- | --- |
| `gemini` | `~/.gemini/config/skills/agent-teams` |
| `claude` | `~/.claude/skills/agent-teams` |
| `codex` | `~/.codex/skills/agent-teams` |
| `agents` | `~/.agents/skills/agent-teams` |
| `t3-antigravity` | `~/.t3/userdata/providers/antigravity/<id>/config/skills/agent-teams` |

Windows 上默认使用 `-Mode Auto`。Antigravity 会跳过 `config/skills/` 下的目录联接，因此 `gemini` 和 `t3-antigravity` 使用 `Copy`，而 `claude`、`codex`、`agents` 和自定义目标使用 `Link`（目录联接）。也可显式指定 `-Mode Copy` 或 `-Mode Link`。在 macOS 和 Linux 上，`--mode auto` 默认创建符号链接。保持检出目录的位置，链接即可持续生效。链接已指向同一解析后源目录时，重跑会复用已有的技能链接。

使用 `-Force` 或 `--force` 替换已有目录或其他链接时，安装器会将原内容移到目标父目录外的同级 `<parent>-backup/` 目录（默认命名目标为 `../skills-backup/`；位于文件系统根目录下的目标为该根目录下的 `.agent-teams-backup/`），并为备份加上时间戳，避免智能体重复加载 `SKILL.md`。任一目标被阻塞时，预演和正式安装都会先回报冲突并以非零状态退出。若 `mv` 不支持 `-T`，Bash 安装器使用 Perl 按指定路径重命名。[PowerShell 安装器](scripts/install.ps1)、[Bash 安装器](scripts/install.sh)

在 T3 Code 中，通过 MCP 设置或 `t3_mcp_server_update` 注册服务。命令填 `codegraph`，参数填 `serve --mcp --no-telemetry`。Windows 上通过 npm 安装后，也可用 `node` 作为命令。将 `npm prefix -g` 返回目录下的 `node_modules/@colbymchenry/codegraph/npm-shim.js` 绝对路径放在参数首位。

将 `.codegraph/` 加入各项目的 `.gitignore`，然后在项目根目录构建索引。

```bash
codegraph init
```

在 T3 Code 顶层项目或 Scratch 会话中，可显式选择 `agent-teams`，符合条件的开发和审查任务也可通过技能发现自动启用。

## 自定义预设

默认预设列出了 T3 Code 的精确目标字段。可将角色映射到其他模型，并在首次委派前用 `orchestrator_capabilities` 核对可用选项。更换模型时保留上下文隔离、审查路由和互不冲突的写入范围。[默认预设](presets/gemini-gpt-default.md)、[自定义模型指南](presets/custom-models.md)

## 致谢

- 基于技能组织工程流程。 [obra/superpowers](https://github.com/obra/superpowers)
- 结构化审查与工程工作流。 [EveryInc/compound-engineering](https://github.com/EveryInc/compound-engineering-plugin)
- 模型专长分工与异构团队。 [oh-my-opencode (Oh My OpenAgent)](https://github.com/code-yeongyu/oh-my-openagent)
- 以规格和验收标准驱动实施。 [github/spec-kit](https://github.com/github/spec-kit)
- 明确阶段边界与上下文。 [gsd-build/get-shit-done](https://github.com/gsd-build/get-shit-done)

## 许可证

[MIT](LICENSE) © 2026 t3-agent-teams contributors。版本变更记录见 [CHANGELOG.md](CHANGELOG.md)。
