# Gemini + GPT default preset / 默认预设

[English README](../README.md) | [中文 README](../README.zh-CN.md)

Use the resolved `target` values with T3 Code `delegate_task`. Query `orchestrator_capabilities` once in the current thread before its first delegation and check the available models and option values.

通过 T3 Code `delegate_task` 委派时使用运行时解析的 `target` 字段。当前线程首次委派前调用一次 `orchestrator_capabilities`，核对可用模型和选项取值。

| Role / 角色 | Provider instance | Model | Options |
| --- | --- | --- | --- |
| Orchestrator and arbiter / 主编排与仲裁 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` |
| Atomic Builder / 原子实施者 | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"high"}` by default, `{"reasoningEffort":"xhigh"}` for hard coding / 默认 High，疑难编码用 XHigh |
| Read-only Researcher and Planner / 只读调研与方案思考者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` for discovery, `{"thought_level":"xhigh"}` for ambiguous requirements, complex trade-offs, or deep root causes / 常规调研用 High，需求未明、复杂权衡或深层根因用 XHigh |
| Logic & Plan Reviewer / 深度逻辑与方案审查者 | `codex` | `gpt-6.3-astra` | Code review: `{"reasoningEffort":"xhigh"}` by default (up to `"max"` for high-risk L-tier core concurrency/security only); Pre-code plan critique: `{"reasoningEffort":"high"}` by default (`"xhigh"` for core concurrency/security/major refactors) / 代码审查默认 XHigh（仅 L 级高风险核心并发/安全最高升 Max）；方案前置对抗审默认 High（核心并发/安全/大型重构升 XHigh） |
| Global Reviewer / 跨模型家族全局审查者 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` by default, `modes.deep`: `{"thought_level":"xhigh"}` for high-risk core architecture/concurrency/security or complex refactors / 默认 High，高风险核心架构/并发/安全或复杂重构用 `modes.deep`（XHigh） |
| UI Designer / UI 定调设计师 | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` by default, `modes.deep`: `{"thought_level":"xhigh"}` / 默认 High，`modes.deep` 为 XHigh |
| Visual Aesthetic Reviewer / 视觉审美审查者 | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"high"}` by default, `modes.deep`: `{"reasoningEffort":"xhigh"}` / 默认 High，`modes.deep` 为 XHigh |

The built-in Layer 0 defaults use two models across seven roles (`gemini-4-neon` and `gpt-6.3-astra`). At runtime, `resolve-models.ps1` / `resolve-models.sh` read `~/.t3/agent-teams.json` for per-role model and mode overrides. Config edits take effect without editing the skill or reinstalling a Windows Copy install. [Custom model preset](custom-models.md)

Layer 0 内置默认值由两种模型承担七个角色，分别是 `gemini-4-neon` 和 `gpt-6.3-astra`。运行时由 `resolve-models.ps1` / `resolve-models.sh` 读取 `~/.t3/agent-teams.json`，可按角色局部覆写模型与档位。配置修改后生效，无需改技能文件，Windows Copy 安装也无需重装。[自定义模型预设](custom-models.md)

Select Neon High as the default top-level session.

Any lead handles styling tweaks, missing interaction states, and views using locked repo tokens or the frozen Golden Page directly. In stage A, send greenfield sites, Golden Page direction, new visual directions, major redesigns, and work requiring heavy UI skills to a fresh `designer` (`role: "design"`, `isolation: "shared"`). Only `designer` loads optional heavy UI skills. Routine redesigns stay read-only and output a repo-anchored spec with style anchors, per-screen visual subjects, quantitative typography, and an upfront Anti-Slop banlist; greenfield sites, Golden Pages, and hero visual pages default to Prototype-First mode, letting `designer` author a renderable visual prototype and real Token CSS in a scoped path before handing frozen captures and source to `builder`.

Stage B runs a separate, fresh, read-only `visual_reviewer` after implementation and applicable gates pass — by default on greenfield sites, Golden Pages, and major redesigns, and on demand for smaller redesigns. Check the model family of the actual reviewer, including fallbacks, against the `designer` or lead that set the direction (configuring a third family such as Claude in `~/.t3/agent-teams.json` separates design, coding, and visual review; if `visual_reviewer` shares a family with `builder`, the lead also verifies prototype fidelity on key captures). The reviewer must inspect real `1440px`/`390px` captures of the fixed version or the corresponding user-authorized browser view. If the target is unavailable, cannot read the visuals, or shares the model family of whoever set the direction, check `trustedFallbacks` in order for an image-capable target from a different family. If none qualifies, report the coverage gap and ask the user to authorize a substitute. Each stage uses its role's default or `modes.deep` for multi-page design systems or deep redesigns. Glaring AI-slop, weak hierarchy, or prototype-fidelity drift can be graded `P1`, and visual findings receive an independent 1-round visual polish and re-capture budget separate from code-review fixes. [UI playbook](../skills/agent-teams/references/ui-playbook.md)

默认顶层会话选择 Neon High。

各主会话直接处理局部样式、交互态补齐及沿用锁定仓库 Token 或已定稿 Golden Page 的页面。阶段 A 将从零建站、Golden Page 定调、新视觉方向、重大改版和需要重型 UI 技能的任务交给全新 `designer`（`role: "design"`、`isolation: "shared"`），可选重型 UI 技能仅由 `designer` 按需加载。常规改版只读输出含风格锚点、每屏视觉主体、量化排版与前置 Anti-Slop 禁令的设计规范；从零建站、Golden Page 与核心视觉页默认走视觉原型模式，允许 `designer` 在限定样板路径直接产出可渲染视觉原型与真实 Token CSS，经 `1440px`/`390px` 截图定稿后再交 `builder` 工程化落地。

阶段 B 在实施完成且适用门禁通过后另建独立只读 `visual_reviewer`——从零建站、Golden Page 和重大改版默认执行，常规改版按需执行。按实际定调方（`designer` 或内联定调主会话）与实际审查目标（含兜底）核对跨家族覆盖（推荐在 `~/.t3/agent-teams.json` 将审图配成第三家族如 Claude，彻底错开定调、写码与审图；若审图与 `builder` 同家族，主会话收口前须对照定稿图复核质感还原度）。审查者须实际读取固定版本的 `1440px`/`390px` 截图或对应的用户授权浏览器画面。目标不可用、无法读图或与实际定调方同模型家族时，按序核对可读图且跨家族的 `trustedFallbacks`，用尽仍无合格目标时报告覆盖缺口并请用户授权替代。各阶段按角色选用默认档位，多页设计系统或深度改版用 `modes.deep`。明显 AI 模板感、层级失衡或原型质感脱节可判 `P1`，视觉发现享有独立 1 轮视觉精修与复截复核，不挤占代码审查修复额度。[UI 编排手册](../skills/agent-teams/references/ui-playbook.md)

For clear, localized changes, the lead writes the implementation brief directly. Use `researcher` for routine solo exploration, broad searches, long logs and web research. For two or more complementary or diagnostic investigations in parallel, or a high-risk read-only assessment, split across model families by default. Keep broad or web research with `researcher` and reuse the resolved `logic_reviewer` for source, protocol and boundary analysis (`plan_critique` for routine work, `plan_critique_high_risk` for deep analysis). Both use `role: "research"` and `isolation: "shared"`. Mechanical shards may share a model. Check that the actual plan author and pre-code critic come from different families, including after fallbacks. Use Neon XHigh for ambiguous requirements, architectural trade-offs or deep cross-module root causes.

Run pre-code plan critique for complex or high-risk implementation plans developed during deep research, or when the plan touches ≥2 core modules, public APIs/protocols/schemas, concurrent state machines, auth/security boundaries, or multi-lane `worktree` slice contracts, or when the user requests plan review. If research resolves to a clearly localized S-tier change, routine single-module M-tier change, or read-only findings and no other trigger applies, skip critique by default. Use one fresh, read-only Astra pass (`role: "review"`, `isolation: "shared"`, `high` by default, `xhigh` for core concurrency/security/major refactors, 6–10 tool calls). For a Codex-authored plan, switch the critic to Neon High (or `modes.deep` XHigh for core concurrency/security/major refactors). The lead verifies each objection against code and revises the implementation brief in place within a single round. On every path, whether or not plan critique runs, use a 3–5 line summary to confirm the direction with the user before implementation when the work involves breaking changes, public API/schema changes, new heavy dependencies, or material disagreements about the implementation approach. Research uses CodeGraph first where indexed and cites actual `file:line` reads or verified CodeGraph output for every symbol, interface, and dependency. Mark unverified assumptions `待证` and keep them out of the implementation brief’s established facts.

明确且局部的改动由主会话直接写实施简报。单路常规探索、广度调研、长日志和联网交给 `researcher`。并行 ≥2 路互补或诊断型调研、高风险纯只读评估默认跨家族。广度或联网走 `researcher`，源码、协议与边界深审复用已解析的 `logic_reviewer`（常规 `plan_critique`，深度 `plan_critique_high_risk`）。两路均用 `role: "research"`、`isolation: "shared"`。同质机械分片可同模型并行。含兜底在内，实际方案作者与前置审查者仍须跨家族。需求未明、复杂架构权衡或跨模块深层根因用 Neon XHigh。

经深度调研推演的复杂/高风险实施方案，或涉及跨 ≥2 核心模块、公共 API 或协议变更、持久化或对外 Schema 变更、并发状态机、鉴权安全边界、多路 `worktree` 切片契约，或用户要求审方案时，实施前先过方案前置对抗审查。调研后收敛为明确局部 S 级、常规单模块 M 级或纯只读结论且未命中其他条件时，默认跳过。派发全新只读 Astra 任务（`role: "review"`、`isolation: "shared"`，默认 `high`，核心并发/安全/大型重构升 `xhigh`，6–10 次调用预算）。方案由 Codex 拟定时改派 Neon High（核心并发/安全/大型重构用 `modes.deep` 升 XHigh）。主会话逐条实证核验并在原地修订实施简报，严格上限 1 轮。无论是否触发前置审，涉及破坏性改动、公共 API 变更、持久化或对外 Schema 变更、引入重型依赖或实质路线分歧时，须先用 3–5 行核心结论向用户确认方向，再进入实施。已索引时调研优先用 CodeGraph。每个符号、接口及依赖引用实际读过的 `file:line` 或已核实的 CodeGraph 输出。未核实的假设标为 `待证`，禁止作为既定事实写入实施简报。

### Layer 0 Atomic Builder example / Layer 0 原子实施示例

```json
{
  "role": "implementation",
  "mode": "async",
  "isolation": "shared",
  "target": {
    "providerInstanceId": "codex",
    "model": "gpt-6.3-astra",
    "options": { "reasoningEffort": "high" }
  },
  "task": "<compressed brief, exact paths, hard constraints, gate commands>"
}
```

The Atomic Builder only writes or fixes code and runs deterministic gates from a clarified, unambiguous brief. Open-ended discovery and architectural reasoning belong to research. The default `reasoningEffort` is `"high"`. The `hard_coding` mode uses `"xhigh"` for tasks such as complex concurrency, distributed races, or low-level algorithms. If source code or a compiler or typecheck diagnostic contradicts a brief premise, stop immediately and report the premise and concrete evidence to the lead. Do not guess or work around the conflict.

原子实施者只按已厘清且无歧义的简报编写代码、定向修复并运行确定性门禁。开放式探索和架构研判由调研承担。`reasoningEffort` 默认为 `"high"`，复杂并发、分布式竞态或底层算法等疑难编码使用 `hard_coding` 模式，档位为 `"xhigh"`。若源码或编译、类型检查报错与简报前提冲突，立即停手，向主会话回报冲突前提与具体证据。禁止猜测或绕过冲突。

Use `shared` by default for single-track, dependent or build-intensive tasks. Use `worktree` only for 2–3 independent writers that need to run concurrently, have a committed base and available dependencies, and save enough time to justify checkout, cold builds and extra memory. Limit heavy builds to two concurrent workers.

For plan and code reviewers use `role: "review"` (visual reviews use `role: "design"`). Use `mode: "async"` and a read-only task with access to the intended snapshot. `role` is a routing field. Put the read-only constraint in `task`. For routine M changes, `logic_reviewer` reviews once and the lead from another family verifies the diff. If the actual implementer (lead or `builder`), `logic_reviewer` and lead all share one family, add a parallel blind review by `global_reviewer` from another family. L-tier review is mandatory for any change that crosses ≥2 packages/core modules, integrates multiple parallel slices/waves, touches public APIs/protocols/config/contracts/generators or security-sensitive/auth/redaction boundaries, affects core architecture, involves a complex refactor, or is subject to a user-requested full review. Never downgrade to M. For L-tier changes, start Astra (`XHigh` by default, up to `Max` for high-risk core concurrency or security review) and Neon (`High` by default, `modes.deep` `XHigh` for high-risk core architecture/concurrency/security or complex refactors) as separate asynchronous calls for parallel blind reviews with the same raw evidence and follow the host's wakeups.

单线、有依赖或重构建默认用 `shared` 串行。仅当 2–3 路无冲突写入确需并发、提交基线及依赖产物就绪，且节省的时间足以抵消检出、冷编译和内存开销时，才用 `worktree`。重构建最多 2 路。

方案与代码审查使用 `role: "review"`（视觉审查使用 `role: "design"`）。使用 `mode: "async"`，确保审查任务可读取指定快照。`role` 用于路由，须在 `task` 中明示只读约束。常规 M 级由 `logic_reviewer` 单审，跨家族主会话核验 diff。若实际实施者（主会话或 `builder`）、`logic_reviewer` 与主会话三者同家族，并行补派跨家族 `global_reviewer` 盲审。跨 ≥2 个包/核心模块、合并多路并行切片/Wave、改公共 API/协议/配置/契约/生成器/安全敏感/脱敏或鉴权边界、涉及核心架构或复杂重构、用户要求全面审查，命中任一即强制 L 级，禁止降判为 M。L 级分别异步启动 Astra（默认 `XHigh`，高风险核心并发/安全最高升 `Max`）和 Neon（默认 `High`，高风险核心架构/并发/安全或复杂重构用 `modes.deep` 升 `XHigh`），提供相同的原始证据供并行双盲审查，并按工具唤醒继续。

Use `isolation: "shared"` for every read-only `review`, `research`, or `design` delegate inspecting uncommitted changes. Keep the parent's working tree steady while delegates read it. Worktrees start from a committed baseline.

只读 `review`、`research` 或 `design` 子任务读取未提交改动时，必须用 `isolation: "shared"`。读取期间由主会话保持工作树不变。worktree 从提交基线创建。

Route by risk and use the matching review prompts. [Task templates / 任务与审查模板](../skills/agent-teams/references/task-templates.md)
