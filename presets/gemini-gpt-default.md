# Gemini + GPT default preset / 默认预设

[English README](../README.md) | [中文 README](../README.zh-CN.md)

Use these exact `target` values with T3 Code `delegate_task`. Query `orchestrator_capabilities` once in the current thread before its first delegation and check the available models and option values.

通过 T3 Code `delegate_task` 委派时使用下列 `target` 字段。当前线程首次委派前调用一次 `orchestrator_capabilities`，核对可用模型和选项取值。

| Role / 角色 | Provider instance | Model | Options |
| --- | --- | --- | --- |
| Orchestrator and arbiter / 主编排与仲裁 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` |
| Atomic Builder / 原子实施者 | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"high"}` (default / 默认) |
| Researcher / 只读探索者 | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"high"}` |
| Logic Reviewer / 深度逻辑审查者 | `codex` | `gpt-6.2-astra` | `{"reasoningEffort":"max"}` |
| Global Reviewer / 跨模型家族全局审查者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"xhigh"}` |

The preset assigns three models to five roles. Select Neon High as the default top-level session.

Any lead handles styling tweaks, missing interaction states, and views using locked repo tokens or the frozen Golden Page directly. For greenfield sites, Golden Page direction, major redesigns requiring heavy UI skills, and new visual direction that draws on multiple references or is led by a non-Neon session, delegate a fresh, read-only pre-build design spec to `antigravity` / `gemini-4-neon` with `role: "design"` and `isolation: "shared"`. Optional heavy UI skills load only in the design child.

An optional post-build visual audit uses a separate, fresh, read-only `design` task after implementation and applicable gates pass. Audit against a fixed snapshot with no concurrent writers, using user-provided captures or explicitly authorized browser inspection. Design tasks default to `thought_level: "high"`. Use `xhigh` when supported for greenfield multi-page design systems or deep redesign briefs and audits. Both code and visual findings share one automated fix round and one incremental recheck. [UI playbook](../skills/agent-teams/references/ui-playbook.md)

默认预设用三种模型承担五个角色。默认顶层会话选择 Neon High。

各主会话直接处理局部样式、交互态补齐及沿用锁定仓库 Token 或已定稿 Golden Page 的页面。从零建站、Golden Page 定调、需重型 UI 技能的重大改版，以及需综合多份参考或由非 Neon 主会话负责的新视觉方向，用 `role: "design"` 和 `isolation: "shared"` 委派全新的只读 `antigravity` / `gemini-4-neon` 任务编写实施前设计规范。可选重型 UI 技能仅在设计子任务中加载。

实施完成且适用门禁通过后，另建全新的只读设计任务进行可选视觉审查。审查固定快照，期间没有并行写入，画面证据限于用户提供的截图或明确授权的浏览器检查。设计任务的 `thought_level` 默认 `high`，全新多页设计系统或需深入定调／审查的重大改版在支持时用 `xhigh`。代码与视觉发现共用一轮自动修复和一轮增量复审。[UI 编排手册](../skills/agent-teams/references/ui-playbook.md)

For broad repository discovery or long logs, delegate with `role: "research"` and `isolation: "shared"`. Use the Researcher target by default or Neon High for very long context.

大范围仓库探索或长日志调查使用 `role: "research"` 和 `isolation: "shared"`。默认选择只读探索者目标，需要超长上下文时用 Neon High。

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

Use `reasoningEffort: "high"` for routine slices and targeted P0/P1 fixes by default. Escalate to `"max"` only for genuinely difficult work, such as concurrency or distributed races, complex low-level algorithms, or a difficult issue that `high` failed to resolve. Never use `xhigh` for the Atomic Builder in this preset.

常规切片和定向 P0/P1 修复默认使用 `reasoningEffort: "high"`。仅在遇到复杂并发或分布式竞态、复杂底层算法，或用 `high` 未能解决的疑难问题时升至 `"max"`。本预设的原子实施者禁止使用 `xhigh`。

For a single-track delegation use `isolation: "shared"`. Worktree builders use an available committed base. For reviewers use `role: "review"`, `mode: "async"` and a read-only task with access to the intended snapshot. `role` is a routing field. Put the read-only constraint in `task`. On L-tier changes, start Astra Max and Neon XHigh as separate asynchronous calls with the same raw evidence and follow the host's wakeups.

单线委派使用 `isolation: "shared"`。worktree 实施者需要可用的提交基线。审查使用 `role: "review"` 与 `mode: "async"`，确保审查任务可读取指定快照。`role` 用于路由，须在 `task` 中明示只读约束。L 级分别异步启动 Astra Max 和 Neon XHigh，提供相同的原始证据并按工具唤醒继续。

Use `isolation: "shared"` for every read-only `review`, `research`, or `design` delegate inspecting uncommitted changes. Keep the parent's working tree steady while delegates read it. Worktrees start from a committed baseline.

只读 `review`、`research` 或 `design` 子任务读取未提交改动时，必须用 `isolation: "shared"`。读取期间由主会话保持工作树不变。worktree 从提交基线创建。

Route by risk and use the matching review prompts. [Task templates / 任务与审查模板](../skills/agent-teams/references/task-templates.md)
