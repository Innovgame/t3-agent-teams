# Gemini + GPT default preset / 默认预设

[English README](../README.md) | [中文 README](../README.zh-CN.md)

Use these exact `target` values with T3 Code `delegate_task`. Query `orchestrator_capabilities` once in the current thread before its first delegation and check the available models and option values.

通过 T3 Code `delegate_task` 委派时使用下列 `target` 字段。当前线程首次委派前调用一次 `orchestrator_capabilities`，核对可用模型和选项取值。

| Role / 角色 | Provider instance | Model | Options |
| --- | --- | --- | --- |
| Orchestrator and arbiter / 主编排与仲裁 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` |
| Atomic Builder / 原子实施者 | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"max"}` |
| Researcher / 只读探索者 | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"high"}` |
| Logic Reviewer / 深度逻辑审查者 | `codex` | `gpt-6.2-astra` | `{"reasoningEffort":"max"}` |
| Global Reviewer / 跨模型家族全局审查者 | `antigravity` | `gemini-4-carbon` | `{"thought_level":"high"}` |

Select Neon High as the default top-level session. The Neon target is also used with `role: "design"` for a read-only advisor under a non-Neon lead or for an isolated major UI audit. Use `"thought_level": "xhigh"` for the advisor when the audit needs deeper analysis.

默认顶层会话选择 Neon High。非 Neon 主会话需要只读 UI 顾问，或重大 UI 改版需要隔离审查时，使用相同的 Neon 目标及 `role: "design"`。需要深入分析时，顾问可用 `"thought_level": "xhigh"`。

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
    "options": { "reasoningEffort": "max" }
  },
  "task": "<compressed brief, exact paths, hard constraints, gate commands>"
}
```

For a single-track delegation use `isolation: "shared"`. Worktree builders use an available committed base. For reviewers use `role: "review"`, `mode: "async"` and a read-only task with access to the intended snapshot. `role` is a routing field. Put the read-only constraint in `task`. On L-tier changes, start Astra and Carbon as separate asynchronous calls with the same raw evidence and follow the host's wakeups.

单线委派使用 `isolation: "shared"`。worktree 实施者需要可用的提交基线。审查使用 `role: "review"` 与 `mode: "async"`，确保审查任务可读取指定快照。`role` 用于路由，须在 `task` 中明示只读约束。L 级分别异步启动 Astra 和 Carbon，提供相同的原始证据并按工具唤醒继续。

Use `isolation: "shared"` for every read-only `review`, `research`, or `design` delegate inspecting uncommitted changes. Keep the parent's working tree steady while delegates read it. Worktrees start from a committed baseline.

只读 `review`、`research` 或 `design` 子任务读取未提交改动时，必须用 `isolation: "shared"`。读取期间由主会话保持工作树不变。worktree 从提交基线创建。

Route by risk and use the matching review prompts. [Task templates / 任务与审查模板](../skills/agent-teams/references/task-templates.md)
