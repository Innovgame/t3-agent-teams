# Custom model presets / 自定义模型预设

[English README](../README.md) | [中文 README](../README.zh-CN.md) | [Default preset / 默认预设](gemini-gpt-default.md)

## English

### Runtime configuration

Edit `~/.t3/agent-teams.json` to change models and modes. The resolver reads edits the next time it runs, including on a Windows Copy install. The skill and templates can stay as installed. To use another user config path, set `T3_AGENT_TEAMS_CONFIG` before running the resolver. The optional `$schema` field points to the [bundled JSON Schema](../skills/agent-teams/schemas/models.schema.json) for editor validation. Initialization fills it with the schema URL.

| Role key | Allowed `modes` |
| --- | --- |
| `orchestrator` | None. This role suggests a model for a new top-level session. |
| `builder` | `hard_coding` |
| `researcher` | `deep` |
| `logic_reviewer` | `routine_review`, `plan_critique`, `plan_critique_high_risk`, `code_review_max` |
| `global_reviewer` | `deep` |
| `designer` | `deep` |
| `visual_reviewer` | `deep` |

Resolution applies four layers from lowest to highest priority: built-in defaults, global user config, repository `.t3-agent-teams.json`, then repository `.t3-agent-teams.local.json`. Changing only a role's `model` inherits its options and modes. Providing `providerInstanceId` requires `model` in the same entry. A changed provider ID clears inherited `options` and `modes` before applying fields in the new entry. Each resolved mode includes that role's base options. An undefined mode uses the base options. The parser checks option keys for duplicates within each `options` or `modes` object using ASCII case folding and rejects keys that collide.

**Temporary routing.** Only the user config accepts `temporary`. Each wave resolves again. Use `disabledProviders` to block an entire provider, or `disabledModels` (exact `providerInstanceId/model` entries such as `["antigravity/gemini-helium"]`) to block a single degraded model while keeping sibling models active. Affected roles promote the first enabled user fallback and set `fallbackPromoted=true`; a blocked role has a null target and cannot be dispatched. Add `profile: "astra-only"` or `profile: "neon-only"` to pin all seven roles and clear alternatives. Disabling Codex/`codex/gpt-6.3-astra` (or Antigravity/`antigravity/gemini-4-neon`) blocks the corresponding profile. Existing repository approvals still apply. The lead model remains under host control. When a user-layer `temporary` block omits `expiresAt`, the resolver surfaces `noExpiry=true` in both text and JSON output to remind the user to review stale temporary rules. Expired `temporary.expiresAt` blocks restore normal routing and surface `temporary_expired` in `warnings`. Both JSON (`crossFamily`, `warnings`) and summary text also surface same-family review warnings (`same_family_dual_review`, `same_family_all_reviewers_as_builder`, `same_family_ui_review`) so single-family overrides never masquerade silently as cross-family blind review.

For one task or session, repeat `-Profile astra-only|neon-only` (or `-AstraOnly` / `-NeonOnly`; `--profile` / `--astra-only` / `--neon-only` on Bash) on each invocation. Add `-AllowSameFamilyReview` / `--allow-same-family-review` only with consent. These flags retain provider exclusions. Explicit permission allows same-family independent reviews when cross-family coverage is unavailable. Disclose coverage and retain blind review counts and visual checks. Remove the block to restore defaults or set an optional UTC `expiresAt` in `YYYY-MM-DDTHH:mm:ssZ` format.

The global user config is trusted by default. It can pre-authorize an ordered `roles.<role>.fallbacks` array of targets, each with `providerInstanceId`, `model`, and optional `options` and `modes`. When a target is unavailable, the lead consumes `trustedFallbacks` directly from the resolver JSON. It contains only the validated user-layer entries. Each mode already includes that fallback's base options. The effective `fallbacks` list can be replaced by a repo layer, whose origin is reported in `fallbacksSource`. Report any fallback used and ask the user to authorize a substitute if the trusted list cannot supply a usable target. Repo overrides marked `approval=required` need explicit consent. A Git-tracked `.t3-agent-teams.local.json` is rejected.

Initialize the user file with `scripts/install.ps1 -InitConfig` or `bash scripts/install.sh --init-config`. The installers honor dry runs and preserve existing config even with `-Force` / `--force`. To initialize without installing, validate the layers, or inspect the resolved targets, run these from the repository root.

```powershell
.\skills\agent-teams\scripts\resolve-models.ps1 -Init
.\skills\agent-teams\scripts\resolve-models.ps1 -Check -RepoPath .
.\skills\agent-teams\scripts\resolve-models.ps1 -Json -RepoPath .
```

```bash
bash ./skills/agent-teams/scripts/resolve-models.sh --init
bash ./skills/agent-teams/scripts/resolve-models.sh --check --repo .
bash ./skills/agent-teams/scripts/resolve-models.sh --json --repo .
```

`-Check` / `--check` validates the config without writing files. `-Json` / `--json` reports effective roles, options, and approval flags. See the model-only override example in the [English README](../README.md#customize-the-preset).

### Role selection and manual edits

Map the roles to provider instances and models available in your T3 Code environment. The default Global Reviewer is `antigravity` / `gemini-4-neon` with `thought_level: "high"` (`modes.deep`: `"xhigh"`). To use a different Gemini model from the lead, you can choose `gemini-4-carbon` with `thought_level: "high"` when supported.

| Role | Choose for | Keep in the workflow |
| --- | --- | --- |
| **Orchestrator** | Long-context synthesis and, for UI work, multimodal judgment | Own the spec, short Task Briefs, integration, UI direction, and evidence-based triage. |
| **Atomic Builder** | Coding, targeted fixes, and deterministic gates from a clarified brief. The default is `codex` / `gpt-6.3-astra` with `reasoningEffort: "high"`. The `hard_coding` mode uses `reasoningEffort: "xhigh"`. | Give each worker exact read/write paths, constraints, and gate commands. If source code or compiler or typecheck diagnostics contradict a brief premise, stop immediately and return the evidence to the lead. Do not guess or work around the conflict. Prefer serial `shared` for single-track or heavy builds. Use 2–3 independent worktrees only when parallel savings cover cold builds and memory costs. Cap heavy builds at two. |
| **Read-only Researcher and Planner** | The default is `antigravity` / `gemini-4-neon` with `thought_level: "high"` for large repositories or long logs and `"xhigh"` for unclear requirements, architecture trade-offs, or deep cross-module root causes. | Use fresh, read-only `role: "research"` tasks with `isolation: "shared"`. Use CodeGraph first where indexed. Cite actual `file:line` reads or verified CodeGraph output for every symbol, interface, and dependency. Mark unverified assumptions `待证` and keep them out of the implementation brief’s established facts. |
| **Logic & Plan Reviewer** | Deep code reasoning, adversarial plan critique, and test judgment | Fresh, read-only pass. Before coding complex/high-risk plans, challenge premises, edge cases, races, missing callers, and over-engineering within 6–10 tool calls (max 1 round; use a different model family than the planner). After coding, review spec, raw diff, and touched files for logic, races, security, performance, and coverage. |
| **Global Reviewer** | System-level reasoning, from a different model family than the Logic & Plan Reviewer for parallel blind review | Fresh, read-only review of the same inputs. Cover spec drift, cross-module contracts, architectural coherence, and UI or docs sync. |
| **UI Designer** | Multimodal UI direction and Golden Page prototyping before engineering. The default is `antigravity` / `gemini-4-neon` with `thought_level: "high"`, with `deep` using `"xhigh"`. | Use a fresh `design` task (`isolation: "shared"`). Stay read-only for routine specs; on greenfield sites or Golden Pages, author a renderable visual prototype and real Token CSS in a scoped path, freeze captures with the lead, then hand off to the Builder. |
| **Visual Aesthetic Reviewer** | Image-capable, independent visual critique after rendering. Choose a different model family from whoever set the UI direction (a third family such as Claude separates design, coding, and visual review). Layer 0 defaults to `codex` / `gpt-6.3-astra` with `reasoningEffort: "high"`, with `deep` using `"xhigh"`. | Use a fresh, read-only `design` task. Inspect real `1440px`/`390px` rendered evidence against the locked prototype/spec and grade P0/P1/P2 (glaring AI-slop, hierarchy breakdown, or prototype-fidelity drift can be `P1`). Visual findings get an independent 1-round polish and re-capture budget. If the reviewer cannot read the visuals, immediately report the review as incomplete. |

Use `researcher` for routine solo exploration, broad searches, long logs and web research. For two or more complementary or diagnostic investigations in parallel, or a high-risk read-only assessment, split across model families by default. Keep broad or web research with `researcher` and reuse the resolved `logic_reviewer` for source, protocol and boundary analysis (`plan_critique` for routine work, `plan_critique_high_risk` for deep analysis). Both use `role: "research"` and `isolation: "shared"`. Mechanical shards may share a model. Check that the actual plan author and pre-code critic come from different families, including after fallbacks.

1. Call `orchestrator_capabilities` once per thread before its first delegation. Record the provider instance ID, model ID, option keys and values, and whether cross-provider delegation is available. Provider-specific options go under `target.options`.
2. Select the Orchestrator model for the top-level session. Set runtime defaults in the external user config. The role table describes responsibilities. [Skill workflow](../skills/agent-teams/SKILL.md), [task templates](../skills/agent-teams/references/task-templates.md), [UI playbook](../skills/agent-teams/references/ui-playbook.md)
3. The lead handles S directly. For routine M changes, one independent `logic_reviewer` reviews the diff and the lead verifies the findings. Authorized Astra-only work keeps that single review. Formal CLI contracts retain their stricter reviewer requirements. All L changes require two independent parallel blind reviews. Check cross-family coverage using the active session and the actual review targets after overrides or fallbacks. Report any gap to the user and get agreement on any substitute.
4. Keep reviewer briefs read-only. For implementation tasks, start post-code review after the integrated changes pass applicable gates. Fix verified blockers within scope, rerun relevant checks and re-review according to risk. Stop on two consecutive failures of the same kind or an edit loop. Only formal contracts require tracking repair and review rounds. Visual polish and fresh captures stay independent. Run pre-code plan critique independently with its own budget and round limit. For standalone reviews, report existing gate failures with the findings. Enable serial anti-anchoring review only on explicit request.

## 简体中文

### 运行时配置

修改 `~/.t3/agent-teams.json` 即可调整模型与档位。解析器下次运行时读取新内容，无需修改 Markdown，Windows Copy 模式也无需重装。使用其他全局配置路径时，可在运行解析器前设置 `T3_AGENT_TEAMS_CONFIG`。可选的 `$schema` 指向[内置 JSON Schema](../skills/agent-teams/schemas/models.schema.json)，便于编辑器校验。初始化会自动填入 Schema URL。

| 角色键 | 允许的 `modes` |
| --- | --- |
| `orchestrator` | 无，仅提示新顶层会话的模型选型 |
| `builder` | `hard_coding` |
| `researcher` | `deep` |
| `logic_reviewer` | `routine_review`、`plan_critique`、`plan_critique_high_risk`、`code_review_max` |
| `global_reviewer` | `deep` |
| `designer` | `deep` |
| `visual_reviewer` | `deep` |

四层配置从低到高依次为内置默认值、用户全局配置、仓库 `.t3-agent-teams.json`、仓库 `.t3-agent-teams.local.json`。只替换角色的 `model` 会继承原有选项和档位。填写 `providerInstanceId` 时须在同一条目提供 `model`。若提供方 ID 发生变化，先清空继承的 `options` 与 `modes`，再应用新条目。展开后的档位包含该角色的基础选项。未定义的档位使用基础选项。解析器对同一 `options` 或 `modes` 对象内的选项键按 ASCII 不区分大小写检查重复，并拒绝大小写折叠后冲突的键。

**临时路由**仅接受用户层配置，每波委派前重新解析。可用 `disabledProviders` 屏蔽整个提供方，或用 `disabledModels`（精确 `providerInstanceId/model` 格式，例如 `["antigravity/gemini-helium"]`）只屏蔽单个异常模型而保留同提供方其他模型。主目标受阻的角色依序提升首个可用的用户兜底，并标记 `fallbackPromoted=true`；用尽时该角色为 `blocked=true`，目标为空。加上 `profile: "astra-only"` 或 `profile: "neon-only"` 将七个角色固定为对应单模型并清空备用列表；禁用对应提供方或模型时该模式全部受阻。项目审批照常执行，顶层会话仍由宿主控制。用户层 `temporary` 未设置 `expiresAt` 时，解析器会在文本摘要与 JSON 中输出 `noExpiry=true`，提醒核对长期滞留的临时策略；`expiresAt` 过期后自动恢复原配置，并在 `warnings` 中输出 `temporary_expired` 提醒清理。解析器同时输出 `crossFamily` 与同家族告警（`same_family_dual_review`、`same_family_all_reviewers_as_builder`、`same_family_ui_review`），防止静态覆写静默退化为单家族伪双盲。

```json
{
  "temporary": {
    "disabledModels": ["antigravity/gemini-helium"],
    "expiresAt": "2026-12-28T00:00:00Z"
  }
}
```

仅接受同家族审查时才在 `temporary` 中另加 `"allowSameFamilyReview": true`。删除 `temporary` 恢复原配置，或设置 UTC 秒级 `expiresAt`，格式为 `YYYY-MM-DDTHH:mm:ssZ`。单任务或会话内每波传 `-Profile astra-only|neon-only`（或 `-AstraOnly` / `-NeonOnly`，Bash 对应 `--profile` / `--astra-only` / `--neon-only`），仅在获准时追加 `-AllowSameFamilyReview` / `--allow-same-family-review`。参数保留用户禁用列表。已授权时若无法跨家族，允许同家族独立审查，保留双盲人数、审图要求并报告覆盖情况。

用户全局配置默认可信，可以通过有序的 `roles.<角色>.fallbacks` 数组预授权兜底。每个目标须包含 `providerInstanceId` 和 `model`，可选填 `options` 与 `modes`。目标不可用时，主会话直接使用解析 JSON 的 `trustedFallbacks`，其中仅包含已校验的用户层条目，每个档位均已合并该兜底目标的基础选项。仓库层可替换生效的 `fallbacks`，其来源记录在 `fallbacksSource`。告知用户实际使用的兜底目标，可信列表用尽后请用户授权其他目标。仓库级覆写标记 `approval=required`，须经用户明确确认。Git 已跟踪的 `.t3-agent-teams.local.json` 会被拒绝。

安装时可用 `scripts/install.ps1 -InitConfig` 或 `bash scripts/install.sh --init-config` 初始化用户文件。安装器支持预演，即使传入 `-Force` / `--force` 也保留已有配置。也可在仓库根目录运行以下命令，独立初始化、校验配置或查看生效目标。

```powershell
.\skills\agent-teams\scripts\resolve-models.ps1 -Init
.\skills\agent-teams\scripts\resolve-models.ps1 -Check -RepoPath .
.\skills\agent-teams\scripts\resolve-models.ps1 -Json -RepoPath .
```

```bash
bash ./skills/agent-teams/scripts/resolve-models.sh --init
bash ./skills/agent-teams/scripts/resolve-models.sh --check --repo .
bash ./skills/agent-teams/scripts/resolve-models.sh --json --repo .
```

`-Check` / `--check` 只读校验配置。`-Json` / `--json` 输出生效角色、选项及审批标记。仅覆写模型的示例见[中文 README](../README.zh-CN.md#自定义模型预设)。

### 角色选型与手动修改

将各角色映射到 T3 Code 环境可用的 provider 实例与模型。默认全局审查者为 `antigravity` / `gemini-4-neon`，`thought_level` 为 `high`，`deep` 档位用 `xhigh`。如果希望全局审查者和主会话使用不同的 Gemini 模型，可在环境支持时改用 `gemini-4-carbon`，`thought_level` 为 `high`。

| 角色 | 选择依据 | 保留的工作约束 |
| --- | --- | --- |
| **主编排（Orchestrator）** | 长上下文综述能力。UI 任务还需要多模态判断。 | 管理规格、短简报、集成与 UI 定调，依据证据仲裁。 |
| **原子实施者（Atomic Builder）** | 按已厘清的简报编写代码、定向修复并运行确定性门禁。默认用 `codex` / `gpt-6.3-astra`，`reasoningEffort` 为 `"high"`，疑难编码（`hard_coding`）用 `"xhigh"`。 | 每人接收精确读写路径、约束和门禁命令。若源码或编译、类型检查报错与简报前提冲突，立即停手并向主会话回报证据。禁止猜测或绕过冲突。单线或重构建优先 `shared` 串行。仅当并发收益覆盖冷编译和内存开销时，才用 2–3 路独立 `worktree`，重构建最多 2 路。 |
| **只读调研与方案思考者（Researcher and Planner）** | 默认用 `antigravity` / `gemini-4-neon`。大仓库或长日志调查用 `thought_level: "high"`，需求未明、架构权衡或跨模块深层根因用 `"xhigh"`。 | 新建只读 `role: "research"` 任务，使用 `isolation: "shared"`。已索引时优先用 CodeGraph。每个符号、接口及依赖引用实际读过的 `file:line` 或已核实的 CodeGraph 输出。未核实的假设标为 `待证`，禁止作为既定事实写入实施简报。 |
| **逻辑与方案审查者（Logic & Plan Reviewer）** | 深度代码推理、方案对抗挑刺与测试判断。 | 在全新上下文中只读核查。实施复杂/高风险方案前，在 6–10 次工具调用内对抗核伪前提、边界、竞态、遗漏调用方与过度设计（最多 1 轮，且与拟定方案的模型保持跨家族）；编码完成后只读规格、原始 diff 与改动文件，检查逻辑、竞态、安全、性能和覆盖。 |
| **全局审查者（Global Reviewer）** | 系统层推理能力，并行双盲审时选择与逻辑与方案审查者不同的模型家族。 | 在全新上下文中只读同样的材料，核查需求偏离、跨模块契约、架构一致性以及 UI 或文档同步。 |
| **UI 定调设计师（UI Designer）** | 实施前多模态 UI 定调与 Golden Page 视觉原型制作。默认用 `antigravity` / `gemini-4-neon`，`thought_level` 为 `high`，`deep` 档位用 `xhigh`。 | 使用全新 `design` 任务（`isolation: "shared"`）。常规改版保持只读；从零建站或 Golden Page 允许在限定路径直接产出可渲染视觉原型与 Token CSS，经截图定稿后交由实施者工程化落地。 |
| **视觉审美审查者（Visual Aesthetic Reviewer）** | 渲染后独立做视觉审美挑刺。选择与实际定调方不同的模型家族且具备读图能力（推荐配置第三家族如 Claude，彻底错开定调、写码与审图）。Layer 0 默认用 `codex` / `gpt-6.3-astra`，`reasoningEffort: "high"`，`deep` 档位用 `"xhigh"`。 | 使用全新只读 `design` 任务，实际读取 `1440px`/`390px` 画面证据并对照原型/规范按 P0/P1/P2 分级（明显 AI 模板感、层级失衡或原型质感脱节可判 `P1`），享有独立 1 轮视觉精修与复截复核。无法读图时立即回报未完成，禁止源码推断。 |

单路常规探索、广度调研、长日志和联网交给 `researcher`。并行 ≥2 路互补或诊断型调研、高风险纯只读评估默认跨家族。广度或联网走 `researcher`，源码、协议与边界深审复用已解析的 `logic_reviewer`（常规 `plan_critique`，深度 `plan_critique_high_risk`）。两路均用 `role: "research"`、`isolation: "shared"`。同质机械分片可同模型并行。含兜底在内，实际方案作者与前置审查者仍须跨家族。

1. 每个线程首次委派前调用一次 `orchestrator_capabilities`。记录 provider 实例 ID、模型 ID、选项键值和跨 provider 委派能力。各 provider 的选项写在 `target.options` 下。
2. 为顶层会话选择主编排模型。角色表说明分工，运行时模型通过外部配置调整。[技能工作流](../skills/agent-teams/SKILL.md)、[任务模板](../skills/agent-teams/references/task-templates.md)、[UI 编排手册](../skills/agent-teams/references/ui-playbook.md)
3. S 级由主会话复核。常规 M 级由一位独立 `logic_reviewer` 审查，主会话核验 diff。已授权全 Astra 时仍单审。正式契约另按交付手册执行。L 级强制并行双盲审。按实际主会话和覆写或兜底后的目标核对跨家族覆盖。向用户说明覆盖缺口并就替代模型取得一致。
4. 保持审查只读。集成后的改动通过适用门禁后，才启动实施后代码审查。范围内修复已核实的 P0/P1，重跑相关验证，按风险增量复审。同类失败连续两次或修改陷入循环时熔断。仅正式契约需要登记修复和复审额度。视觉精修与复截复核单独处理。写码前方案对抗审独立执行，使用独立预算与轮次。单独的审查将已有门禁失败与发现一并回报。抗锚定串行复审由用户明确启用。
