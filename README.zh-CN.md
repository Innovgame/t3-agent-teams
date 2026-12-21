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
  <a href="https://github.com/Innovgame/t3-agent-teams/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Innovgame/t3-agent-teams/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/Innovgame/t3-agent-teams/tags"><img alt="version" src="https://img.shields.io/github/v/tag/Innovgame/t3-agent-teams?color=0891b2&label=version"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/github/license/Innovgame/t3-agent-teams?color=141518"></a>
  <a href="skills/agent-teams/SKILL.md"><img alt="harness" src="https://img.shields.io/badge/harness-T3%20Code-0ea5e9"></a>
  <a href="https://www.npmjs.com/package/@colbymchenry/codegraph"><img alt="codegraph" src="https://img.shields.io/badge/codegraph-MIT-22c55e"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/workflow-dark.svg" />
    <img alt="t3-agent-teams 编排架构图，含主控 Neon High、可选只读思考者 Neon High/XHigh 与条件触发的方案对抗审 Astra High/XHigh、纯写码 Astra 6.3 High/XHigh，以及 Astra（默认 XHigh，仅 L 级高风险核心并发或安全审查最高升 Max）与 Neon High/XHigh 的分级双盲审" src="assets/workflow-light.svg" />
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

内置技能主文件 [SKILL.md](skills/agent-teams/SKILL.md) 控制在 120 行且 7,500 字符以内，通过分层组织、按需加载细则减少常驻上下文。任务摘要与对外输出自动跟随用户当前对话语言。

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

- **调研与实施分开。** Gemini 4 Neon 梳理仓库并对照外部资料，独立的 Codex `gpt-6.3-astra` 任务可并行追踪本地协议。实施者按限定范围的简报写码并运行确定性门禁。
- **消除长会话上下文衰减。** 陌生大仓探索、重型 UI 技能加载与代码审查全都在用完即弃的全新子会话中执行，主会话和编码子任务始终停留在推理最敏锐的短上下文区间。
- **CodeGraph 证据锚定交接。** 只读调研默认使用轻量本地 Tree-sitter 知识图谱（`@colbymchenry/codegraph`，MIT），仅暴露单一 `codegraph_explore` MCP 工具零 schema 膨胀，把每个接口、调用链和影响半径锚定到真实 `file:line`。
- **写码前后双段跨家族把关。** 复杂或高风险方案在 `builder` 动笔前先过一轮 Astra 6.3 前置对抗审查（默认 `high`，核心并发/安全/大型重构升 `xhigh`，6–10 次调用预算），拦截前提错判、边界漏项与过度设计。实施完成后 L 级改动由 Astra 6.3（默认 `xhigh`，高风险核心并发/安全最高升 `max`）与 `Neon High`（高风险核心架构/并发/安全或复杂重构升 `xhigh`）并行独立双盲审。

### 真机实测亮点

基于内置零依赖 [`evals/`](evals/README.md) 套件，在一个 1,208 文件的真实生产级 Electron + TypeScript + Three.js Monorepo 上完成盲测与端到端闭环消融（[完整脱敏实测报告](evals/BENCHMARKS.md)）：

| 实测实验 | 对照基线 | `t3-agent-teams` | 实测收益 |
| --- | --- | --- | --- |
| **端到端修 Bug + 隐藏 Vitest 官方测试 Oracle** | 裸单模型 `Neon High`：940s、`+320/-13` 行、85 轮 / 10.8M tokens | 三段闭环（`Researcher+CG` → `Builder` → `M 级审查`）：**770s**（至完码 639s）、`+107/-6` 行、11/11 Oracle 全绿 | **含独立审查快 18%**，**代码膨胀降 67%**，消除长会话上下文衰减 |
| **CodeGraph + 内联剪枝护栏**（1,208 文件 PR 审查） | 无 CG：613K tokens / 25 次调用；无剪枝 CG：1.52M tokens / 49 次调用 | `+CodeGraph` + 剪枝护栏：**234K tokens / 15 次调用 / 4 轮**，7/7 P1 全部命中 | 较无剪枝 **-84.6% tokens**（较无 CG **-61.9%**）且零 P1 召回损失 |
| **跨家族双盲审**（1,208 文件 Golden-PR 回放） | 单路 `Neon High`：50% 历史逃逸召回（2/5 消费者） | `GPT-6.3-Astra XHigh` + `Neon XHigh` 双盲：**100% 逃逸召回**、5/5 消费者全覆盖并各自抓出独有缺陷 | 覆盖面严格高于任一单模型家族 |
| **UI 审美审查 + Three.js MCP 透传**（[`tier-ui-mcp-bench`](evals/README.md#ui-审美与领域-mcp-回归基准tier-ui-mcp)） | `v1.1.0`：视觉 P0/P1 召回 33.3%（`2/6`）、MCP 跨后端命中 50%、14 次冗余网搜 | `v1.2.0`：**100% 视觉 P0/P1 召回**（`6/6`）、**100% MCP 命中**（23 次调用、0 次冗余网搜、0 启动失败） | 视觉召回 **+66.7pp**，MCP 命中 **+50pp** |

### 端到端 3D / UI 三家族闭环实拍（`v1.2.0`）

以下为隔离环境全链路实测（**KRONOS M1** 程序化 `three@0.187.0` PBR 声学雕塑配置器）的真实 WebGL 2.0 渲染截屏：阶段 A-Proto（`gemini-4-neon` 精准加载 `ui-ux-pro-max` + `design-system` + `threejsresources` MCP，零误载官网技能）→ 工程落地（`gpt-6.3-astra` 调用 `threejsresources` MCP，0 报错、0 裸 hex）→ 阶段 B 独立审图（`claude-opus-5-5` 实读双端真图**一次通过：P0=0、P1=0、P2=2**，HUD 与原型像素偏差仅 `0.08%`，并落地 3 行 P2 光影微调）：

<table>
  <tr>
    <td align="center" width="74%">
      <img alt="KRONOS M1 桌面端 1440x900 Three.js r187 WebGL 2.0 实拍" src="assets/e2e-kronos-desktop.png" />
      <br /><sub>桌面端 <code>1440×900</code> — Three.js r187 实时 PBR + 三层 Token HUD</sub>
    </td>
    <td align="center" width="26%">
      <img alt="KRONOS M1 移动端 390x844 Three.js r187 WebGL 2.0 实拍" src="assets/e2e-kronos-mobile.png" />
      <br /><sub>移动端 <code>390×844</code> — 零横向溢出、44px 触控热区</sub>
    </td>
  </tr>
</table>

## 默认模型分工

默认预设由两个模型承担七个专业角色：

| 角色 | 提供方 | 模型与档位 | 职责 |
| --- | --- | --- | --- |
| **主编排与仲裁** | `antigravity` | `gemini-4-neon` · `high` | 吸收对话与参考压缩简报、高影响方案向用户确认、合回 worktree 并仲裁审查发现。 |
| **原子实施者（纯写码）** | `codex` | `gpt-6.3-astra` · `high`（疑难升 `xhigh`） | 按已厘清的施工简报写代码、定向修 P0/P1 并跑通确定性门禁。 |
| **只读调研与方案思考者** | `antigravity` | `gemini-4-neon` · `high` / `xhigh` | 配合 CodeGraph 梳理陌生大仓（`high`），或在需求未明、复杂架构权衡与跨模块深层根因时厘清方案与接口边界（`xhigh`）。 |
| **深度逻辑与方案审查者** | `codex` | `gpt-6.3-astra` · 方案前置审默认 `high`（核心并发/安全/大型重构升 `xhigh`）；代码审查默认 `xhigh`（仅 L 级高风险核心并发/安全最高升 `max`） | 全新只读短上下文：写码前对复杂方案做对抗挑刺（核伪前提、边界、竞态、遗漏调用方与过度设计）；写码后查逻辑缺陷、边界条件、并发/状态竞态、安全、性能与测试缺口。 |
| **跨模型家族全局审查者** | `antigravity` | `gemini-4-neon` · `high`（深度 `xhigh`） | 全新只读上下文，查规格遗漏或偏离、跨模块隐式契约、架构一致性、过度设计与 UI/文档同步。 |
| **UI 定调设计师** | `antigravity` | `gemini-4-neon` · `high`（深度 `xhigh`） | 实施前定调视觉方向，产出锚定仓库的设计规范或可渲染 Golden Page 视觉原型与 Token CSS。 |
| **视觉审美审查者** | `codex` | `gpt-6.3-astra` · `high`（深度 `xhigh`） | 渲染后独立实读 `1440px`/`390px` 截图，使用与定调方不同家族的模型做审美审查（推荐在 `~/.t3/agent-teams.json` 配成第三家族如 Claude）。 |

- **多顶层兼容：** Claude 顶层会话同样委派 `builder` 实施代码。Codex 顶层会话可直接完成单线实施，并按需在独立的 `worktree` 中派发并行 `builder` 任务。
- **视觉原型优先与独立视觉精修。** 主会话直接处理局部样式、交互态补齐及沿用锁定仓库 Token 或已定稿 Golden Page 的页面。阶段 A 将从零建站、Golden Page 定调、重大改版、新视觉方向及需要重型 UI 技能的任务交给全新 `designer`（仅 `designer` 按需加载 `design-taste-frontend` / `ui-ux-pro-max`）。常规改版只读输出含风格锚点、每屏视觉主体、量化排版与前置 Anti-Slop 禁令的规范；**从零建站、Golden Page 与核心视觉页默认走视觉原型模式**，允许 `designer` 在限定样板路径直接落地可渲染视觉原型与真实 Token CSS（完整启用重型 UI 技能的素材与浏览器门禁），经 `1440px`/`390px` 截图定稿后交由 `builder` 工程化与接入业务。阶段 B（独立只读 `visual_reviewer`）在从零建站、Golden Page 和重大改版中**默认执行**，实读双端真实截图并核对跨家族覆盖（推荐三家族错开；若审图与 `builder` 同家族，主会话须对照定稿图复核质感还原度）。明显 AI 模板感、层级失衡或原型质感脱节可判 `P1`，视觉发现享有**独立 1 轮视觉精修与复截复核**，不挤占代码审查修复额度。[UI 编排手册](skills/agent-teams/references/ui-playbook.md)

## 五项上下文防衰减机制

1. **三档探索、思考与条件触发前置审。**
   - 局部小修由主会话直接实施验证，常规功能用简短简报交给实施者。
   - [实施简报](skills/agent-teams/references/task-templates.md#3-原子实施--builder)只附当前切片的关键入口和约束。把已采纳的前审风险写成触发步骤、可观察结果和验证方法。终审前逐项核对断言与执行结果，独立审查者只看原始规格、验收条件和冻结改动。
   - [测试环境与夹具复用](skills/agent-teams/references/task-templates.md#测试环境与夹具复用)优先沿用相邻用例的工厂，每例隔离状态。可按需检查指定路径和配置差异，初始化失败要标明哪些断言尚未执行。
   - 实施者用已有证据[自检](skills/agent-teams/references/task-templates.md#交付前自检)范围和回归。主会话可用 `node skills/agent-teams/scripts/review-brief.mjs --digest` 零依赖生成冻结指纹，或一次生成完整[共用审查材料](skills/agent-teams/references/task-templates.md#共用审查材料)，汇总 Git 变化、调用方线索、门禁证据和缺口，保留独立审查。
   - [常规 M 快速路径](skills/agent-teams/SKILL.md#常规-m-快速路径)适用于已定位、已有测试入口的局部改动，保留默认档位和独立单审。需交接时可[采集验证回执](skills/agent-teams/references/task-templates.md#采集验证回执)，仍须核对最近一次尝试和实际覆盖。
   - **并行异构调研。** 单路常规探索、广度调研、长日志和联网交给 `researcher`。并行 ≥2 路互补或诊断型调研、高风险纯只读评估默认跨家族。广度或联网走 `researcher`，源码、协议与边界深审复用已解析的 `logic_reviewer`（常规 `plan_critique`，深度 `plan_critique_high_risk`）。两路均用 `role: "research"`、`isolation: "shared"`。同质机械分片可同模型并行。含兜底在内，实际方案作者与前置审查者仍须跨家族。
   - **需求未明、复杂架构权衡或跨模块深层根因：** `researcher` 升档 Neon XHigh 厘清方案与接口边界。
   - **复杂/高风险方案前置对抗审（最多 1 轮）。** 经深度调研推演的复杂/高风险实施方案，或涉及核心模块间联动、公共 API 或协议变更、持久化或对外 Schema 变更、并发状态机、鉴权安全边界、多路 `worktree` 切片契约，或用户要求审方案时，写码前派一轮全新只读 Astra（默认 `high`，核心并发/安全/大型重构升 `xhigh`，6–10 次调用预算），核伪前提、查边界、竞态和遗漏调用方，并检验能否简化方案。方案由 Codex 拟定时改派 Neon High（核心并发/安全/大型重构升 `xhigh`）。调研后收敛为明确局部 S 级、常规单模块 M 级或纯只读结论且未命中其他条件时，默认跳过。主会话逐条实证核验，在同一轮内原地修订简报。无论是否触发前置审，涉及破坏性改动、公共 API 变更、持久化或对外 Schema 变更、引入重型依赖或实质路线分歧时，须先用 3–5 行核心结论向用户确认方向，再进入实施。
2. **代码证据锚定与前提冲突即停。**
   - 调研与方案中的每个符号、接口和依赖都必须引用实际读过的 `file:line` 或已核实的 CodeGraph 输出；未核实假设标为 `待证` 留在主会话，禁止作为既定事实传给实施者。
   - 若源码或编译/类型检查报错与简报前提冲突，`builder` 首次发现即停手并回报冲突前提与具体证据，禁止猜测或绕路硬凑。
3. **零污染 CodeGraph 强制预检与交接。**
   - 任意代码仓库首次派发 `delegate_task` 前（含纯只读架构评估、实施与审查），主会话先执行内置的 [ensure-codegraph.ps1](skills/agent-teams/scripts/ensure-codegraph.ps1) / [ensure-codegraph.sh](skills/agent-teams/scripts/ensure-codegraph.sh)：常规预检**先写入**本仓本地排除文件（`git rev-parse --git-path info/exclude`）再非交互执行 `codegraph init --yes --local-only`（并禁用无 watch 时的自动 Git hooks 写入），彻底不污染 `git status`、`git diff`、Git hooks 与团队 `.gitignore`。派发 M/L 级审查前执行 `-Sync` / `--sync`，并将状态填入模板必填 `CodeGraph:` 字段；子任务优先用 `codegraph_explore` MCP，宿主因工具预算截断未加载 MCP 时直接走只读 CLI（`explore / node / callers / impact / affected`）。
   - 用户明确禁止**任何磁盘写入**时，首次预检及审查前均改传 `-ReadOnly` / `--read-only`，零写入检测既有索引，与 `-Sync` / `--sync` 互斥。
4. **优先共享工作树与隔离交接。**
   - 拆分前核对[独立验收与并行收益](skills/agent-teams/references/task-templates.md#独立验收与并行收益)。实现和对应回归由同一人负责。用就绪切片耗时之和减去最长一路，与额外准备、资源争用和合回耗时比较。各路可独立验证时，仅串行执行需要独占资源的联验。
   - 单线、有依赖或重构建默认用 `shared` 串行。仅当 2–3 路无冲突写入确需并发、提交基线及依赖产物就绪，且节省的时间足以抵消检出、冷编译和内存开销时，才用 `worktree`。重构建最多 2 路。
   - `shared` 保留工作树改动。隔离实施者跑通门禁后在本地原子提交，回报 `worktreePath`、`branch` 与 `commit SHA`（禁止 push）。主会话按依赖顺序合回并验证组合门禁。
   - 使用 Node.js 20+ 和 Git 对单仓只读巡检，指定可信集成分支的完整引用。运行 [audit-worktrees.ps1](skills/agent-teams/scripts/audit-worktrees.ps1) 并传入 `-RepoPath . -BaseRef refs/heads/main -Json`，或运行 [audit-worktrees.sh](skills/agent-teams/scripts/audit-worktrees.sh) 并传入 `--repo . --base-ref refs/heads/main --json`。默认仅考虑 `~/.t3/worktrees` 下的 `t3/` 分支。移除前须[逐项核验并取得用户确认](skills/agent-teams/references/task-templates.md#worktree-合回审计与安全确认回收-sop)。
5. **确定性门禁先于实施后代码审查，修复轮次有上限。**
   - 每个实施切片及集成后的改动均须通过适用的 `build`、`typecheck`、`lint`、`test` 门禁，才启动实施后代码审查。写码前方案对抗审独立执行，使用独立预算与轮次。单独的只读审查将已有门禁失败随发现一并回报。
   - [首次失败](skills/agent-teams/references/task-templates.md#首次失败与定向修复)先确定出错步骤。独立审查结束后，主会话用原触发条件[核对回归](skills/agent-teams/references/task-templates.md#审查发现的复现与回归)，范围内修复已核实的 P0/P1，重跑相关验证，按风险增量复审。同类失败连续两次或修改陷入循环时熔断。仅正式契约需要登记修复和复审额度。
   - [增量验证与复审](skills/agent-teams/references/task-templates.md#增量验证与复审)可用 `snapshot --review` 对照两轮变化。保留独立审查，边界不明时完整复审。[离线成本统计](evals/README.md#复审与返工成本)分别计算累计和去重叠时长。

## 分级审查与防卡死协议

### S / M / L 审查路由

按行为变化、故障波及范围和验证难度定级。文件类型和包数只作提示。 先排查 L 级风险，能证明低风险且容易验证才选 S，其余选 M。例如只改配置注释或跨包纠正文案拼写可选 S，单文件改核心并发状态机仍选 L。

| 级别 | 适用场景 | 审查方式 |
| --- | --- | --- |
| **S** | 影响小、可直接核对的局部修改 | 主会话直接核对原始 diff 与门禁结果，不派审查子任务。 |
| **M** | 局部行为变化，影响边界明确，可针对性回归 | 常规 M 级由一位独立 `logic_reviewer` 审查，主会话核验 diff。已授权全 Astra 时仍单审。正式契约另按交付手册执行。 |
| **L** | 公共 API、协议或共享契约变化，安全、脱敏、鉴权、核心并发或架构变更，跨模块联动、复杂重构、难验证的高影响故障，或用户要求全面审查 | Astra（默认 XHigh，高风险核心并发/安全最高升 Max）与 Neon（默认 High，高风险核心架构/并发/安全或复杂重构升 XHigh）各自接收相同规格和 diff，并行双盲审查。主会话去重、核实并分级。 |

若用户明确要求串行终审，可按需启用抗锚定串行复审（Neon High，高风险升 XHigh，先读原始 diff 独立记录发现，再通过 `childThreadId` 或仓库外临时路径核验 Astra 报告）。

### 子 Agent 防呆与防卡死协议

- **非交互与退出边界：** 所有命令必须非交互且自带退出边界（如 `git --no-pager`，禁止无超时启动阻塞式 watch / dev server）。
- **同错 2 次即熔断。** 主会话和子任务批量操作前先验证 1 项。同一工具、命令、门禁或批量操作连续同类失败 2 次，或陷入 A–B 来回修改时立即停手，回报已尝试方案、精确报错、根因假设和待决项。
- **不轮询排障 SOP：** 平时严格遵循 T3 Code 异步唤醒，禁止轮询 `task_status` 或用 `sleep`/定时器；仅在用户提示卡住或明显超时时，主会话单次 `t3_thread_read(..., view: "activity", limit: 6)` 诊断，确认 `Provider retry` 假死或死循环后立即 `task_cancel`，收紧范围新建 `delegate_task` 重跑。
- **深度审查收敛护栏：** Astra 在 M 级与常规 L 级默认使用 `xhigh`，仅 L 级高风险核心并发或安全审查最高可升至 `max`。主会话为每位审查者列出核心待审文件，并显式排除无关生成物、大体积快照或样本、锁文件和 `node_modules`。审查者批量执行只读命令，忽略本地全局或第三方的 `code-review` 等外部审查技能，常规 M 先用最多 3 次批量读取核对差异、直接调用方及回归，证据不足在 10–15 次总预算内继续查证，明确未验证项，风险扩大时升级。L 两路各推演一个反例，分别追踪状态变化和消费方可观察结果。优先将调用预算用于核实疑似 P0/P1 阻断项，已确认为低影响的 P2 顺手记录或标为「待证」，不再为其追加工具轮次。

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
| `-InitConfig` / `--init-config` | 可选初始化 `~/.t3/agent-teams.json`（或 `T3_AGENT_TEAMS_CONFIG` 指定的路径）。遵守 `-DryRun` / `--dry-run`，即使传 `-Force` / `--force` 也保留已有配置。 |
| `-SkipCodeGraph` / `--skip-codegraph` | 跳过 `@colbymchenry/codegraph` 自动配置。 |
| `-InstallRoutingRules` / `--install-routing-rules` | 可选安装全局路由规则，让宿主在顶层复杂任务中调用 `$agent-teams`。仅对有明确映射的宿主（`codex`、`claude`、`gemini`、`t3-antigravity`）生效，跳过 `agents` 和单独指定的 `-Destination` / `--dest` 路径。默认关闭，独立于 `-SkipCodeGraph` / `--skip-codegraph`。 |

### 目标路径与 Windows Antigravity 说明

| 目标 | 安装路径 | Windows `-Mode Auto` |
| --- | --- | --- |
| `gemini` | `~/.gemini/config/skills/agent-teams` | `Copy`（真实目录） |
| `t3-antigravity` | `~/.t3/userdata/providers/antigravity/<id>/config/skills/agent-teams` | `Copy`（真实目录） |
| `claude` | `~/.claude/skills/agent-teams`（设置 `CLAUDE_CONFIG_DIR` 后替换 `~/.claude`） | `Link`（目录联接） |
| `codex` | `~/.codex/skills/agent-teams`（设置 `CODEX_HOME` 后替换 `~/.codex`） | `Link`（目录联接） |
| `agents` | `~/.agents/skills/agent-teams` | `Link`（目录联接） |

- **为什么 Windows `Auto` 对 Antigravity 目标使用 Copy：** Windows 上 Antigravity 的技能扫描器会静默跳过 `config/skills/` 下的目录联接（`ReparsePoint`）。macOS / Linux 上 `--mode auto` 默认使用符号链接。
- **扫描外安全备份：** 使用 `-Force` / `--force` 时，旧目录会被加上时间戳移至目标父目录外的同级 `<parent>-backup/`（默认目标即 `../skills-backup/`；文件系统根目录下为 `.agent-teams-backup/`），避免智能体重复扫描旧版 `SKILL.md`。
- **全局 CodeGraph 规则自动对齐：** 未传 `-SkipCodeGraph` / `--skip-codegraph` 时，安装器在运行 `codegraph install` 后会以原子替换方式仅更新 `~/.gemini/GEMINI.md`、`CLAUDE.md`（兼容 `CLAUDE_CONFIG_DIR`）与 `AGENTS.md`（兼容 `CODEX_HOME`）中 `<!-- CODEGRAPH_START --> ... <!-- CODEGRAPH_END -->` 块内的无条件跳过语句，保留原有符号链接、文件权限与 UTF-8 BOM，不改动用户其他规则。v1.0.0 老用户重跑一次安装器即可自动完成对齐（`Copy` 目标如默认 Windows `gemini` / `t3-antigravity` 需加 `-Force` / `--force`，旧目录会先移至扫描外备份目录）。
- **T3 Code 注册 CodeGraph MCP：** 在 T3 Code MCP 设置或通过 `t3_mcp_server_update` 注册 `codegraph`，命令填 `codegraph`、参数填 `serve --mcp --no-telemetry`（Windows 上通过 npm 安装后也可用 `node` 直启 `npm prefix -g` 下的 `node_modules/@colbymchenry/codegraph/npm-shim.js`）。

子任务按[短回报约定](skills/agent-teams/references/task-templates.md#子任务短回报)以 `DONE`、`DONE_WITH_CONCERNS`、`NEEDS_CONTEXT` 或 `BLOCKED` 开头，再列证据和缺口。主会话仍须核验交付结果。

### 常规审查成本

常规 M 仍由一位独立逻辑审查者复核，内置默认 XHigh。用户明确要求低成本审查且已有针对性回归时，可选 `logic_reviewer.modes.routine_review`（内置 High）。实际候选未配置该模式时沿用其基础选项。方案前审、L 和正式契约保持原要求。按[验证复用条件](skills/agent-teams/references/task-templates.md#验证复用条件)减少同轮重复运行，保留组合门禁。

## 长任务断点恢复

日常 S/M/L 任务直接使用 T3，Rust CLI 可选。按[技能入口](skills/agent-teams/SKILL.md)里的 Category 选择领域检查项写入简报。例如处理 WASM Worker 取消时，可以同时核对内存所有权和并发清理顺序，无需建运行记录。

- 长任务先按[交接清单](skills/agent-teams/references/checkpoints.md#交接与接手)核对现场与在途任务。已有断点时用 `agent-teams resume --thread THREAD --run RUN --spec SPEC --brief` 查看最新任务判定和待核对门禁，去掉 `--brief` 查看历史证据。需要跨会话共享冷却和并发名额时再用[运行时控制](skills/agent-teams/references/runtime.md)。
- 仅用户明确要求[正式契约签收](skills/agent-teams/references/delivery.md)时在实施前冻结契约。已有契约沿用原有证据与额度要求。
- [项目知识与历史指标](skills/agent-teams/references/insights.md)按需使用。需要 CLI 时，在本仓用 Rust 1.89+ 运行 `cargo install --locked --path crates/agent-teams-cli`。
- 已启用项目知识时，可用 `agent-teams knowledge recall --role orchestrator --id-prefix verify. --source Cargo.toml` 查找相关验证命令。命中任一指定来源后仍会核对该条目的全部来源，过期仅返回 ID。命令需要在当前环境重新核实和执行。

## 自定义模型预设

安装时用 `-InitConfig` / `--init-config` 创建 `~/.t3/agent-teams.json`，也可在仓库根目录运行以下命令初始化并校验。

```powershell
.\skills\agent-teams\scripts\resolve-models.ps1 -Init
.\skills\agent-teams\scripts\resolve-models.ps1 -Check -RepoPath .
```

```bash
bash ./skills/agent-teams/scripts/resolve-models.sh --init
bash ./skills/agent-teams/scripts/resolve-models.sh --check --repo .
```

单个模型异常时，可在用户配置顶层加入 `"temporary": {"disabledModels":["antigravity/gemini-helium"],"expiresAt":"2026-12-28T00:00:00Z"}`；整家供应商不可用时可用 `"disabledProviders":["antigravity"]`（未设 `expiresAt` 时会提示 `noExpiry=true`）。需要全员使用 Astra 时，在该对象内加 `"profile":"astra-only"`。仅在接受同家族审查时再加 `"allowSameFamilyReview":true`。删除该段即可恢复。到期时间与单任务用法见[临时路由说明](presets/custom-models.md)。

配置支持全部七个角色，只需覆写要调整的角色。将 `your-codex-review-model` 替换为支持继承的 Codex 选项的可用模型。无需兜底时可省略 `fallbacks`。[JSON Schema](skills/agent-teams/schemas/models.schema.json) 可用于编辑器校验。

```json
{
  "$schema": "https://raw.githubusercontent.com/Innovgame/t3-agent-teams/main/skills/agent-teams/schemas/models.schema.json",
  "roles": {
    "logic_reviewer": {
      "model": "your-codex-review-model",
      "fallbacks": [
        {
          "providerInstanceId": "codex",
          "model": "gpt-6.3-astra",
          "options": {
            "reasoningEffort": "xhigh"
          }
        }
      ]
    }
  }
}
```

技能在运行时读取配置，Windows Copy 安装也无需重装。可通过 `T3_AGENT_TEAMS_CONFIG` 指定其他用户配置路径。用户全局配置默认可信，可预授权兜底。`.t3-agent-teams.json` 或 `.t3-agent-teams.local.json` 中的仓库级覆写须经用户明确确认才可使用。首次委派前调用 `orchestrator_capabilities` 核对提供方、模型与选项。

- [默认 T3 Code 预设](presets/gemini-gpt-default.md)
- [自定义模型映射指南](presets/custom-models.md)

## 文档索引

- [核心编排技能（`SKILL.md`）](skills/agent-teams/SKILL.md)
- [任务委派、审查与卡死处置模板](skills/agent-teams/references/task-templates.md)
- [UI 与建站多智能体编排手册](skills/agent-teams/references/ui-playbook.md)
- [默认模型预设](presets/gemini-gpt-default.md)
- [自定义模型指南](presets/custom-models.md)
- [真机遥测与多维评测骨架（`evals/`）](evals/README.md)
- [真机评测与消融实测报告（`evals/BENCHMARKS.md`）](evals/BENCHMARKS.md)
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

欢迎提交 Issue 和 Pull Request。提交前按平台对安装器、`ensure-codegraph.ps1` / `.sh`、`resolve-models.ps1` / `.sh` 和 `audit-worktrees.ps1` / `audit-worktrees.sh` 执行 PowerShell 5.1 AST 校验与 `bash -n`，确认所有 Bash 脚本保持 LF。按 Draft 7 校验 `skills/agent-teams/schemas/models.schema.json`，运行两版解析器的检查模式，并核对全仓 Markdown 链接及锚点。

| 路径 | 职责 |
| --- | --- |
| `skills/agent-teams/SKILL.md` | 核心编排规则与按需加载的细则入口（≤ 120 行且 ≤ 7,500 字符） |
| `skills/agent-teams/references/` | 按需加载的任务、审查、排障 SOP 与 UI 手册 |
| `skills/agent-teams/scripts/` | 跨平台 CodeGraph 预检（`ensure-codegraph`）、运行时模型解析（`resolve-models`）与工作树只读审计（`audit-worktrees.ps1` / `audit-worktrees.sh`） |
| `skills/agent-teams/schemas/` | 外部模型配置的 JSON Schema |
| `presets/` | 默认 T3 Code 预设与自定义模型替换指南 |
| `scripts/` | 支持自动配置 CodeGraph 的跨平台安装器 |
| `evals/` | 零依赖真实 transcript 遥测提取器、Tier R 审查基准集与 A/B 自动评分器 |
| `assets/` | 深浅自适应 SVG 标志、应用图标与架构流程图 |

---

t3-agent-teams © 2026 t3-agent-teams contributors
