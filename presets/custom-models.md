# Custom model presets / 自定义模型预设

[English README](../README.md) | [中文 README](../README.zh-CN.md) | [Default preset / 默认预设](gemini-gpt-default.md)

## English

Map the roles to provider instances and models available in your T3 Code environment. The default Global Reviewer is `antigravity` / `gemini-4-neon` with `thought_level: "xhigh"`. To use a different Gemini model from the lead, you can choose `gemini-4-carbon` with `thought_level: "high"` when supported.

| Role | Choose for | Keep in the workflow |
| --- | --- | --- |
| **Orchestrator** | Long-context synthesis and, for UI work, multimodal judgment | Own the spec, short Task Briefs, integration, UI direction, and evidence-based triage. |
| **Atomic Builder** | Coding, targeted fixes, and deterministic gates from a clarified brief. The default is `codex` / `gpt-6.2-sol` with `reasoningEffort: "high"`. The only other allowed value is `"max"` for hard coding. | Give each worker exact read/write paths, constraints, and gate commands. If source code or compiler or typecheck diagnostics contradict a brief premise, stop immediately and return the evidence to the lead. Do not guess or work around the conflict. Use up to three independent worktrees. |
| **Read-only Researcher and Planner** | The default is `antigravity` / `gemini-4-neon` with `thought_level: "high"` for large repositories or long logs and `"xhigh"` for unclear requirements, architecture trade-offs, or deep cross-module root causes. | Use fresh, read-only `role: "research"` tasks with `isolation: "shared"`. Use CodeGraph first where indexed. Cite actual `file:line` reads or verified CodeGraph output for every symbol, interface, and dependency. Mark unverified assumptions `待证` and keep them out of the implementation brief’s established facts. |
| **Logic Reviewer** | Deep code reasoning and test judgment | Fresh, read-only review of the spec, raw diff, and touched files. Cover logic, races, security, performance, and coverage. |
| **Global Reviewer** | System-level reasoning, preferably from a different model family than the Logic Reviewer | Fresh, read-only review of the same inputs. Cover spec drift, cross-module contracts, architectural coherence, and UI or docs sync. |

1. Call `orchestrator_capabilities` once per thread before its first delegation. Record the provider instance ID, model ID, option keys and values, and whether cross-provider delegation is available. Provider-specific options go under `target.options`.
2. Select the Orchestrator model for the top-level session. Update the role table and frontmatter `description` in `skills/agent-teams/SKILL.md` and the model references in both reference files. With a linked install the live skill comes from the checkout. With a copied install, refresh the target after editing. [Skill workflow](../skills/agent-teams/SKILL.md), [task templates](../skills/agent-teams/references/task-templates.md), [UI playbook](../skills/agent-teams/references/ui-playbook.md)
3. Keep S direct, M with one Logic Reviewer (add the Global Reviewer in parallel when the lead implements an M-tier change directly within the same model family as the Logic Reviewer), and L with both reviewers launched separately in parallel and kept blind to one another. If a required reviewer is unavailable, report the missing coverage and get agreement on any substitute.
4. Keep reviewer briefs read-only. For implementation tasks, require green gates before review and cap the fix loop at one automated round plus one incremental re-review. For standalone reviews, report existing gate failures with the findings. Enable serial anti-anchoring review only on explicit request.

## 简体中文

将各角色映射到 T3 Code 环境可用的 provider 实例与模型。默认全局审查者为 `antigravity` / `gemini-4-neon`，`thought_level` 为 `xhigh`。如果希望全局审查者和主会话使用不同的 Gemini 模型，可在环境支持时改用 `gemini-4-carbon`，`thought_level` 为 `high`。

| 角色 | 选择依据 | 保留的工作约束 |
| --- | --- | --- |
| **主编排（Orchestrator）** | 长上下文综述能力。UI 任务还需要多模态判断。 | 管理规格、短简报、集成与 UI 定调，依据证据仲裁。 |
| **原子实施者（Atomic Builder）** | 按已厘清的简报编写代码、定向修复并运行确定性门禁。默认用 `codex` / `gpt-6.2-sol`，`reasoningEffort` 仅允许默认的 `high` 与疑难编码专用的 `max`。 | 每人接收精确读写路径、约束和门禁命令。若源码或编译、类型检查报错与简报前提冲突，立即停手并向主会话回报证据。禁止猜测或绕过冲突。最多并行三个独立 worktree。 |
| **只读调研与方案思考者（Researcher and Planner）** | 默认用 `antigravity` / `gemini-4-neon`。大仓库或长日志调查用 `thought_level: "high"`，需求未明、架构权衡或跨模块深层根因用 `"xhigh"`。 | 新建只读 `role: "research"` 任务，使用 `isolation: "shared"`。已索引时优先用 CodeGraph。每个符号、接口及依赖引用实际读过的 `file:line` 或已核实的 CodeGraph 输出。未核实的假设标为 `待证`，禁止作为既定事实写入实施简报。 |
| **逻辑审查者（Logic Reviewer）** | 深度代码推理与测试判断。 | 在全新上下文中只读规格、原始 diff 与改动文件，检查逻辑、竞态、安全、性能和覆盖。 |
| **全局审查者（Global Reviewer）** | 系统层推理能力，优先选择与逻辑审查者不同的模型家族。 | 在全新上下文中只读同样的材料，核查需求偏离、跨模块契约、架构一致性以及 UI 或文档同步。 |

1. 每个线程首次委派前调用一次 `orchestrator_capabilities`。记录 provider 实例 ID、模型 ID、选项键值和跨 provider 委派能力。各 provider 的选项写在 `target.options` 下。
2. 为顶层会话选择主编排模型。更新 `skills/agent-teams/SKILL.md` 中的角色表和 frontmatter `description`，并更新两份参考文件中的模型引用。链接安装直接使用检出目录中的技能。复制安装需要在修改后刷新目标副本。[技能工作流](../skills/agent-teams/SKILL.md)、[任务模板](../skills/agent-teams/references/task-templates.md)、[UI 编排手册](../skills/agent-teams/references/ui-playbook.md)
3. S 级由主会话复核，M 级派一位逻辑审查者（当主会话在逻辑审查者同一模型家族内单线直接实施 M 级改动时，并行补派全局审查者确保跨家族覆盖），L 级分别启动两位审查者并保持独立盲审。所需审查者不可用时，说明缺少的覆盖并就替代模型取得一致。
4. 保持审查只读。实施任务在门禁通过后审查，最多进行一轮自动修复和一轮增量复审。单独的审查将已有门禁失败与发现一并回报。抗锚定串行复审由用户明确启用。
