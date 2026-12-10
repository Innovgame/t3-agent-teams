# Gemini + GPT default preset / 默认预设

[English README](../README.md) | [中文 README](../README.zh-CN.md)

Use these exact `target` values with T3 Code `delegate_task`. Query `orchestrator_capabilities` once in the current thread before its first delegation and check the available models and option values.

通过 T3 Code `delegate_task` 委派时使用下列 `target` 字段。当前线程首次委派前调用一次 `orchestrator_capabilities`，核对可用模型和选项取值。

| Role / 角色 | Provider instance | Model | Options |
| --- | --- | --- | --- |
| Orchestrator and arbiter / 主编排与仲裁 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` |
| Atomic Builder / 原子实施者 | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"high"}` by default, `{"reasoningEffort":"max"}` for hard coding only / 默认 High，仅疑难编码用 Max |
| Read-only Researcher and Planner / 只读调研与方案思考者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` for discovery, `{"thought_level":"xhigh"}` for ambiguous requirements, complex trade-offs, or deep root causes / 常规调研用 High，需求未明、复杂权衡或深层根因用 XHigh |
| Logic Reviewer / 深度逻辑审查者 | `codex` | `gpt-6.2-astra` | `{"reasoningEffort":"xhigh"}` by default, up to `{"reasoningEffort":"max"}` for high-risk L-tier core concurrency/security only / 默认 XHigh，仅 L 级高风险核心并发/安全最高升 Max |
| Global Reviewer / 跨模型家族全局审查者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"xhigh"}` |

The preset assigns three models to five roles. Select Neon High as the default top-level session.

Any lead handles styling tweaks, missing interaction states, and views using locked repo tokens or the frozen Golden Page directly. For greenfield sites, Golden Page direction, major redesigns requiring heavy UI skills, and new visual direction that draws on multiple references or is led by a non-Neon session, delegate a fresh, read-only pre-build design spec to `antigravity` / `gemini-4-neon` with `role: "design"` and `isolation: "shared"`. Optional heavy UI skills load only in the design child.

An optional post-build visual audit uses a separate, fresh, read-only `design` task after implementation and applicable gates pass. Audit against a fixed snapshot with no concurrent writers, using user-provided captures or explicitly authorized browser inspection. Design tasks default to `thought_level: "high"`. Use `xhigh` when supported for greenfield multi-page design systems or deep redesign briefs and audits. Both code and visual findings share one automated fix round and one incremental recheck. [UI playbook](../skills/agent-teams/references/ui-playbook.md)

默认预设用三种模型承担五个角色。默认顶层会话选择 Neon High。

各主会话直接处理局部样式、交互态补齐及沿用锁定仓库 Token 或已定稿 Golden Page 的页面。从零建站、Golden Page 定调、需重型 UI 技能的重大改版，以及需综合多份参考或由非 Neon 主会话负责的新视觉方向，用 `role: "design"` 和 `isolation: "shared"` 委派全新的只读 `antigravity` / `gemini-4-neon` 任务编写实施前设计规范。可选重型 UI 技能仅在设计子任务中加载。

实施完成且适用门禁通过后，另建全新的只读设计任务进行可选视觉审查。审查固定快照，期间没有并行写入，画面证据限于用户提供的截图或明确授权的浏览器检查。设计任务的 `thought_level` 默认 `high`，全新多页设计系统或需深入定调／审查的重大改版在支持时用 `xhigh`。代码与视觉发现共用一轮自动修复和一轮增量复审。[UI 编排手册](../skills/agent-teams/references/ui-playbook.md)

For clear, localized changes, the lead writes the coding brief directly. For unfamiliar large repositories or long logs, use a fresh, read-only Neon High delegate with `role: "research"` and `isolation: "shared"`. Use the same role and isolation at Neon XHigh for unclear requirements, complex architectural trade-offs, or deep cross-module root causes. The lead confirms the resulting plan and interface boundaries before dispatching implementation. Research uses CodeGraph first where indexed and cites actual `file:line` reads or verified CodeGraph output for every symbol, interface, and dependency. Mark unverified assumptions `待证` and keep them out of the coding brief’s established facts.

明确且局部的改动由主会话直接写实施简报。陌生大仓库或长日志调查交给全新的 Neon High 只读任务，设置 `role: "research"` 和 `isolation: "shared"`。需求未明、复杂架构权衡或跨模块深层根因沿用同一角色与隔离方式，改用 Neon XHigh。主会话确认方案和接口边界后才委派实施。已索引时调研优先用 CodeGraph。每个符号、接口及依赖引用实际读过的 `file:line` 或已核实的 CodeGraph 输出。未核实的假设标为 `待证`，禁止作为既定事实写入实施简报。

### Atomic Builder example / 委派原子实施示例

```json
{
  "role": "implementation",
  "mode": "async",
  "isolation": "worktree",
  "target": {
    "providerInstanceId": "codex",
    "model": "gpt-6.2-sol",
    "options": { "reasoningEffort": "high" }
  },
  "task": "<compressed brief, exact paths, hard constraints, gate commands>"
}
```

The Atomic Builder only writes or fixes code and runs deterministic gates from a clarified, unambiguous brief. Open-ended discovery and architectural reasoning belong to research. The only allowed `reasoningEffort` values are `"high"` by default and `"max"` for hard coding such as complex concurrency, distributed races, or low-level algorithms. If source code or a compiler or typecheck diagnostic contradicts a brief premise, stop immediately and report the premise and concrete evidence to the lead. Do not guess or work around the conflict.

原子实施者只按已厘清且无歧义的简报编写代码、定向修复并运行确定性门禁。开放式探索和架构研判由调研承担。`reasoningEffort` 仅允许默认的 `"high"` 与疑难编码专用的 `"max"`，后者适用于复杂并发、分布式竞态或底层算法等编码问题。若源码或编译、类型检查报错与简报前提冲突，立即停手，向主会话回报冲突前提与具体证据。禁止猜测或绕过冲突。

For a single-track delegation use `isolation: "shared"`. Worktree builders use an available committed base. For reviewers use `role: "review"`, `mode: "async"` and a read-only task with access to the intended snapshot. `role` is a routing field. Put the read-only constraint in `task`. For routine M-tier changes, start one fresh Astra XHigh read-only review; when the Codex lead implements an M-tier change directly on a single track, start Astra XHigh and Neon XHigh in parallel for cross-family blind review. L-tier review is mandatory for any change that crosses ≥2 packages/core modules, integrates multiple parallel slices/waves, touches public APIs/protocols/config/contracts/generators or security-sensitive/auth/redaction boundaries, affects core architecture, involves a complex refactor, or is subject to a user-requested full review. Never downgrade to M. For L-tier changes, start Astra (`XHigh` by default, up to `Max` for high-risk core concurrency or security review) and Neon XHigh as separate asynchronous calls for parallel blind reviews with the same raw evidence and follow the host's wakeups.

单线委派使用 `isolation: "shared"`。worktree 实施者需要可用的提交基线。审查使用 `role: "review"` 与 `mode: "async"`，确保审查任务可读取指定快照。`role` 用于路由，须在 `task` 中明示只读约束。常规 M 级改动启动一次全新的 Astra XHigh 只读审查；Codex 主会话单线直接实施 M 级改动时，并行启动 Astra XHigh 与 Neon XHigh，确保跨家族盲审覆盖。跨 ≥2 个包/核心模块、合并多路并行切片/Wave、改公共 API/协议/配置/契约/生成器/安全敏感/脱敏或鉴权边界、涉及核心架构或复杂重构、用户要求全面审查，命中任一即强制 L 级，禁止降判为 M。L 级分别异步启动 Astra（默认 `XHigh`，高风险核心并发/安全最高升 `Max`）和 Neon XHigh，提供相同的原始证据供并行双盲审查，并按工具唤醒继续。

Use `isolation: "shared"` for every read-only `review`, `research`, or `design` delegate inspecting uncommitted changes. Keep the parent's working tree steady while delegates read it. Worktrees start from a committed baseline.

只读 `review`、`research` 或 `design` 子任务读取未提交改动时，必须用 `isolation: "shared"`。读取期间由主会话保持工作树不变。worktree 从提交基线创建。

Route by risk and use the matching review prompts. [Task templates / 任务与审查模板](../skills/agent-teams/references/task-templates.md)
