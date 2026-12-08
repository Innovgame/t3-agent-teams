<img src="assets/icon.svg" width="64" height="64" alt="t3-agent-teams">

# t3-agent-teams

[English](README.md) | [简体中文](README.zh-CN.md)

An Agent Skill for coordinating development in T3 Code. The lead session turns the request and repository evidence into short Task Briefs, gives builders scoped changes, and routes verified diffs to fresh reviewers according to risk.

The bundled skill prompts use compact Chinese. Summaries and task outputs follow the user's conversation language.

```mermaid
flowchart LR
    A["Request and repository context"] --> B["Lead · Neon High"]
    B -->|Clear and local| C["Sol High · code, fix, run gates"]
    B -->|Large repo or long logs| R["Read-only Neon High · CodeGraph discovery"]
    B -->|Ambiguity, complex architecture, or deep root cause| X["Read-only Neon XHigh · CodeGraph and code evidence"]
    R --> P["Lead confirms plan and interfaces"]
    X --> P
    P --> C
    C -->|Code or diagnostics contradict the brief| J["Stop and return evidence to lead"]
    C -->|Gates pass| D["Integrate and run deterministic checks"]
    D --> E["S: lead checks the diff"]
    D --> F["M: Astra Max"]
    D --> G["L: Astra Max and Neon XHigh in parallel"]
    E --> H["Lead triages and closes"]
    F --> H
    G --> H
```

## Default model preset

The preset assigns three models to five roles.

| Role | Provider | Model and effort | Responsibility |
| --- | --- | --- | --- |
| Orchestrator, context firewall, UI direction, and arbiter | `antigravity` | `gemini-4-neon` · `high` | Distill chat, research findings, and image references into Task Briefs. Set UI direction, integrate changes, and verify review findings. |
| Atomic Builder | `codex` | `gpt-6.2-sol` · `high` by default, `max` for hard coding only | Write or fix code and run deterministic gates from a clarified, unambiguous brief with exact paths. |
| Read-only Researcher and Planner | `antigravity` | `gemini-4-neon` · `high` for large repositories or long logs, `xhigh` for ambiguity, complex architecture, or deep root causes | In fresh context, map the repository with CodeGraph and clarify the plan and interfaces. Cite code evidence for every symbol, interface, and dependency. |
| Deep Logic Reviewer | `codex` | `gpt-6.2-astra` · `max` | Read the spec, diff, and touched files with fresh context. Find logic defects, edge cases, state races, security or performance issues, and test gaps. |
| Cross-Family Global Reviewer | `antigravity` | `gemini-4-neon` · `xhigh` | Independently check spec coverage, cross-module contracts, architecture, over-engineering, and UI or documentation drift. |

Claude lead sessions delegate implementation using the Atomic Builder preset. Codex lead sessions can implement single-track changes directly and use the same preset to delegate independent modules to worktrees.

Any lead handles styling tweaks, missing interaction states, and views that use locked repo tokens or the frozen Golden Page directly. Fresh, read-only Neon tasks on the shared worktree set direction for greenfield sites, Golden Pages, major redesigns, new visual direction, or tasks needing heavy UI skills (loaded only in the child), with a separate optional audit after gates when child-readable captures or explicit browser authorization are available. [UI playbook](skills/agent-teams/references/ui-playbook.md)

## Five ways to prevent context rot

1. **Separate exploration, planning, and implementation.** Choose the route by scope and uncertainty.

   - **Clear, localized change.** The Neon High lead writes the brief and sends it directly to Sol High.
   - **Unfamiliar large repository or long logs.** Use a fresh, read-only Neon High task with `role: "research"` and `isolation: "shared"`. The delegate maps the code and its impact with CodeGraph. The lead uses the findings to brief Sol High.
   - **Unclear requirements, complex architectural trade-offs, or deep cross-module root causes.** Use the same role and isolation at Neon XHigh to work out the plan and interface boundaries. For breaking changes, public API/schema changes, heavy new dependencies, or multi-route architectural trade-offs, the lead confirms a 3–5 line summary with the user before dispatching code edits; otherwise it confirms and proceeds directly.
   - **CodeGraph setup and fallback.** Before dispatching research on a development task that can write to the repo, the lead runs `codegraph init` at the root if the index is missing and the CLI is available. Add `.codegraph/` to the local Git exclude file identified by `git rev-parse --git-path info/exclude` when applicable and needed. In indexed repos, prefer `codegraph_explore` or the read-only CLI queries `codegraph explore / node / callers / impact / affected` (run `codegraph sync` if CLI queries hit a stale index after large refactors). Without CodeGraph or an index, use targeted searches and file reads.
   - **Ground the handoff in code.** Research and plans cite actual `file:line` reads or verified CodeGraph output for every symbol, interface, and dependency. Mark unverified assumptions `待证` (pending verification) and keep them out of the coding brief’s established facts.
   - **Stop on a premise conflict.** If source code or a compiler or typecheck diagnostic contradicts a brief premise, Sol stops immediately and reports the premise and concrete evidence to the lead. Guessing and workarounds are out of scope.

2. **Slice independent changes.** Give each builder one verifiable outcome and owned files. Fan out two or three independent slices to `worktree` workers when they share a usable committed base (each `worktree` worker commits locally after green gates and reports its branch + commit SHA without pushing; the lead integrates slices in order and resolves conflicts before combined gates). Run dependent changes in sequence. Cap concurrent build lanes at three.
3. **Run deterministic gates before implementation review.** Run the project's applicable build, typecheck, lint, and test commands in each slice, then verify the integrated change. Start implementation review after those checks pass. Standalone reviews report existing gate failures alongside findings.
4. **Match review depth to risk.** Use the S/M/L routing below. Give fresh reviewers the acceptance criteria, raw diff, and touched files. Keep implementation logs and peer findings out of blind reviews.
5. **Limit automated fixes to implementation tasks.** Give a new Sol worker only confirmed P0/P1 findings, exact line references, and verification commands. The lead handles tiny one- to three-line fixes. Allow one automated fix round and one incremental re-review. Keep standalone reviews read-only.

## Review routing

| Tier | Scope | Review |
| --- | --- | --- |
| **S** | Single-file trivial fix or localized tweak | The lead verifies the diff and gate results directly. |
| **M** | Normal feature, multi-file change, or medium bug fix | One fresh, read-only Astra Max review, followed by lead triage. |
| **L** | Core architecture, complex refactor, security-sensitive change, large multi-module delivery, or requested full review | Run independent blind reviews with Astra Max and Neon XHigh in parallel. The lead deduplicates and verifies findings. |

S/M/L governs review depth. For implementation slices and targeted P0/P1 fixes, the Atomic Builder allows only two `reasoningEffort` values. Use `"high"` by default and `"max"` only for hard coding such as complex concurrency, distributed races, or complex low-level algorithms.

When both reviewers identify the same P0/P1 defect, the lead treats it as high confidence. When one reviewer supplies concrete evidence, the lead verifies the cited behavior and assigns severity. Drop subjective preferences. If the user explicitly asks for serial final verification, the fresh Neon XHigh reviewer examines the raw diff and spec independently before checking each Astra finding and listing additional gaps. See the [task and review templates](skills/agent-teams/references/task-templates.md).

## Stall guardrails and prune-and-respawn

Subagents run non-interactive commands with a defined exit condition and use a 2-strike circuit breaker to stop and report a blocker after two consecutive failures of the same command or gate type. The lead waits for T3’s asynchronous wakeups without polling, sleeps, or timers. If the user reports a stall or the task clearly times out, the lead diagnoses it with a single `t3_thread_read` activity check, then uses `task_cancel` and starts a fresh, narrower `delegate_task` when the stall is confirmed.

## Quick start

Open a checkout of this repository. The installer defaults to the bundled [skill](skills/agent-teams/SKILL.md) and the Gemini, Claude, Codex, and shared agents targets. Choose the roots that match your T3 Code setup.

**Windows PowerShell**

```powershell
pwsh -NoProfile -File ./scripts/install.ps1 -DryRun
./scripts/install.ps1 -Targets codex,agents
./scripts/install.ps1 -Targets codex -Mode Copy -Force
./scripts/install.ps1 -Targets t3-antigravity -DryRun
./scripts/install.ps1 -Destination '~/.t3/userdata/providers/antigravity/PROVIDER_ID/config/skills/agent-teams' -Mode Copy
./scripts/install.ps1 -SkipCodeGraph
```

**macOS and Linux**

```bash
bash scripts/install.sh --dry-run
bash scripts/install.sh --targets codex,agents
bash scripts/install.sh --targets codex --mode copy --force
bash scripts/install.sh --targets t3-antigravity --dry-run
bash scripts/install.sh --dest "$HOME/.t3/userdata/providers/antigravity/PROVIDER_ID/config/skills/agent-teams"
bash scripts/install.sh --skip-codegraph
```

Both installers set up CodeGraph by default after installing the skill. If `codegraph` is missing on PATH, they install `@colbymchenry/codegraph` globally using npm. The `gemini`, `claude`, and `codex` targets register CodeGraph with the corresponding standalone CLIs. The `t3-antigravity` target registers it with standalone Antigravity. For a skill-only install, use `-SkipCodeGraph` or `--skip-codegraph`.

Use `-Source` in PowerShell or `--source` in Bash to install another skill directory containing `SKILL.md`.

Pass full skill destination paths as a PowerShell `-Destination` array or with one Bash `--dest` per path. When you supply custom destinations, pass `-Targets` or `--targets` explicitly to include named targets. `t3-antigravity` is opt-in and discovers existing isolated T3 Code Antigravity provider `config` directories, using the skill path below for each one.

| Target | Install path |
| --- | --- |
| `gemini` | `~/.gemini/config/skills/agent-teams` |
| `claude` | `~/.claude/skills/agent-teams` |
| `codex` | `~/.codex/skills/agent-teams` |
| `agents` | `~/.agents/skills/agent-teams` |
| `t3-antigravity` | `~/.t3/userdata/providers/antigravity/<id>/config/skills/agent-teams` |

On Windows, `-Mode Auto` (the default) uses `Copy` for `gemini` and `t3-antigravity` because Antigravity skips junctions under `config/skills/`. It uses `Link` (a junction) for `claude`, `codex`, `agents`, and custom destinations. Use `-Mode Copy` or `-Mode Link` to select a mode explicitly. On macOS and Linux, `--mode auto` defaults to symlinks. Keep the checkout at its installed path so links continue to resolve. Re-running link mode for the same resolved source reuses the skill links.

To replace an existing directory or different link, use `-Force` or `--force`. The installer moves the old entry to a timestamped backup in a sibling `<parent>-backup/` directory outside the target parent (for named targets, `../skills-backup/`; for targets directly under a filesystem root, `.agent-teams-backup/` under that root), so agents do not discover duplicate `SKILL.md` entries. When any target is blocked, both dry runs and live runs report conflicts and exit nonzero before proceeding. The Bash installer uses Perl for exact-path moves when `mv` lacks `-T`. [PowerShell installer](scripts/install.ps1), [Bash installer](scripts/install.sh)

For T3 Code, register the server in T3 MCP settings or with `t3_mcp_server_update`. Set the command to `codegraph` and the arguments to `serve --mcp --no-telemetry`. With npm on Windows, you can use `node` as the command. Prepend the absolute path to `node_modules/@colbymchenry/codegraph/npm-shim.js` under the directory returned by `npm prefix -g` to those arguments.

Add `.codegraph/` to each project's `.gitignore` and build the index from the project root.

```bash
codegraph init
```

Open a top-level T3 Code project or Scratch session and invoke `agent-teams` if you want to select it explicitly. Skill discovery can also activate it for development and review that need this workflow.

## Customize the preset

The default preset lists the exact T3 Code target fields. For a different model lineup, map the roles and check supported options with `orchestrator_capabilities` before the first delegation. Preserve the fresh-context inputs, review routing, and disjoint write scopes when changing models. [Default preset](presets/gemini-gpt-default.md), [custom model guide](presets/custom-models.md)

## Acknowledgements

- Skill-based engineering workflows. [obra/superpowers](https://github.com/obra/superpowers)
- Structured review and engineering workflows. [EveryInc/compound-engineering](https://github.com/EveryInc/compound-engineering-plugin)
- Model specialization and heterogeneous teams. [oh-my-opencode (Oh My OpenAgent)](https://github.com/code-yeongyu/oh-my-openagent)
- Specs and acceptance criteria for implementation. [github/spec-kit](https://github.com/github/spec-kit)
- Bounded phases and explicit context. [gsd-build/get-shit-done](https://github.com/gsd-build/get-shit-done)

## License

[MIT](LICENSE) © 2026 t3-agent-teams contributors. See [CHANGELOG.md](CHANGELOG.md) for release history.
