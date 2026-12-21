<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-mark-dark.svg" />
    <img alt="t3-agent-teams logo" src="assets/logo-mark-light.svg" width="96" height="96" />
  </picture>
</p>

<h1 align="center">t3-agent-teams</h1>
<h3 align="center">
  Heterogeneous multi-model orchestration skill for T3 Code.<br />
  Keep coding contexts short, ground handoffs in CodeGraph, and catch defects with blind cross-family review.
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
    <img alt="t3-agent-teams orchestration architecture showing Lead Neon High, optional Read-Only Neon Thinker with gated Astra High/XHigh Plan Critic, Pure Coding Astra 6.3 High/XHigh, and Tiered Blind Review with Astra (XHigh by default, up to Max for high-risk L-tier core concurrency or security) and Neon High/XHigh" src="assets/workflow-light.svg" />
  </picture>
</p>

```powershell
# Windows (PowerShell 5.1 / 7) — installs the skill and configures CodeGraph automatically
git clone https://github.com/Innovgame/t3-agent-teams.git
pwsh -File .\t3-agent-teams\scripts\install.ps1
```

```bash
# macOS / Linux — installs the skill and configures CodeGraph automatically
git clone https://github.com/Innovgame/t3-agent-teams.git
bash ./t3-agent-teams/scripts/install.sh
```

The bundled skill and templates are written in Chinese. [SKILL.md](skills/agent-teams/SKILL.md) stays within 120 lines and 7,500 characters and links to details loaded on demand to keep token usage low. Summaries and task outputs follow the user's conversation language.

## Table of Contents

1. [Why t3-agent-teams?](#why-t3-agent-teams)
2. [Default model lineup](#default-model-lineup)
3. [How it prevents context rot](#how-it-prevents-context-rot)
4. [Review routing and safeguards](#review-routing-and-safeguards)
5. [Installation and quick start](#installation-and-quick-start)
6. [Customize the preset](#customize-the-preset)
7. [Documentation](#documentation)
8. [License and acknowledgements](#license-and-acknowledgements)
9. [Contribute](#contribute)

## Why t3-agent-teams?

- **Separate research from implementation.** Gemini 4 Neon maps the repository and compares external sources. A fresh Codex `gpt-6.3-astra` task can trace the local protocol while Neon investigates. Builders receive a scoped brief and deterministic checks.
- **Zero context rot across long sessions.** Large repository discovery, heavy UI skills, and code reviews run in disposable fresh-context delegates so neither the lead nor coding workers accumulate stale logs or search noise.
- **CodeGraph-grounded handoffs.** Research tasks query a lightweight local Tree-sitter graph (`@colbymchenry/codegraph`, MIT) with a single MCP schema (`codegraph_explore`), anchoring every symbol and blast radius to verified `file:line` evidence.
- **Orthogonal pre-code & post-code cross-family critique.** Complex or high-risk plans pass through a single bounded adversarial critique by Astra 6.3 (`high` default, `xhigh` for core concurrency/security/major refactors; 6–10 tool calls) before the `builder` starts coding. After implementation, L-tier changes get independent parallel blind reviews from Astra 6.3 (`xhigh` default, up to `max` for high-risk core concurrency/security) and `Neon High` (`xhigh` for high-risk core architecture/concurrency/security or complex refactors).

### Real-machine benchmark highlights

Measured on a 1,208-file Electron + TypeScript + Three.js production monorepo using the bundled zero-dependency [`evals/`](evals/README.md) harness ([full sanitized report](evals/BENCHMARKS.md)):

| Experiment | Baseline | `t3-agent-teams` | Observed gain |
| --- | --- | --- | --- |
| **End-to-end bug fix + hidden Vitest oracle** | Bare `Neon High`: 940s, `+320/-13` lines, 85 turns / 10.8M tokens | 3-stage closed loop (`Researcher+CG` → `Builder` → `M-tier Review`): **770s** (639s to code-complete), `+107/-6` lines, 11/11 oracle PASS | **-18% wall-clock** (incl. independent review), **-67% diff bloat**, zero context rot |
| **CodeGraph + inline pruning guardrail** (1,208-file PR review) | `-CodeGraph`: 613K tokens / 25 calls; `+CodeGraph` unpruned: 1.52M tokens / 49 calls | `+CodeGraph` + pruning guardrail: **234K tokens / 15 calls / 4 turns**, 7/7 P1 recall | **-84.6% tokens** vs unpruned CG (**-61.9%** vs no CG) with 0 P1 recall loss |
| **Cross-family dual-blind review** (1,208-file Golden-PR replay) | Single `Neon High`: 50% Golden recall (2/5 consumers) | `GPT-6.3-Astra XHigh` + `Neon XHigh` blind pair: **100% Golden recall**, 5/5 consumers + unique cross-family catches | Strictly higher coverage than either model family alone |
| **UI visual review + Three.js MCP pass-through** ([`tier-ui-mcp-bench`](evals/README.md#ui-审美与领域-mcp-回归基准tier-ui-mcp)) | `v1.1.0`: 33.3% visual P0/P1 recall (`2/6`), 50% MCP backend hit, 14 web searches | `v1.2.0`: **100% visual P0/P1 recall** (`6/6`), **100% MCP hit** (23 calls, 0 web search, 0 MCP startup failures) | **+66.7pp** visual recall, **+50pp** MCP hit rate |

### End-to-end 3D / UI tri-family showcase (`v1.2.0`)

Real WebGL 2.0 captures from an isolated end-to-end run (**KRONOS M1** procedural Three.js `r187` PBR acoustic sculpture configurator): Stage A-Proto (`gemini-4-neon` loaded `ui-ux-pro-max` + `design-system` + `threejsresources` MCP, 0 misrouted website skills) → Engineering (`gpt-6.3-astra` via `threejsresources` MCP, 0 console errors, 0 raw hex) → Stage B independent visual review (`claude-opus-5-5`, **PASS: P0=0, P1=0, P2=2**, `0.08%` HUD pixel delta from prototype, followed by a 3-line P2 lighting polish):

<table>
  <tr>
    <td align="center" width="74%">
      <img alt="KRONOS M1 Desktop 1440x900 Three.js r187 WebGL 2.0 capture" src="assets/e2e-kronos-desktop.png" />
      <br /><sub>Desktop <code>1440×900</code> — Three.js r187 PBR + 3-layer Token HUD</sub>
    </td>
    <td align="center" width="26%">
      <img alt="KRONOS M1 Mobile 390x844 Three.js r187 WebGL 2.0 capture" src="assets/e2e-kronos-mobile.png" />
      <br /><sub>Mobile <code>390×844</code> — 0 overflow, 44px touch targets</sub>
    </td>
  </tr>
</table>

## Default model lineup

The default preset uses two models across seven specialized roles:

| Role | Provider | Model & Effort | Responsibility |
| --- | --- | --- | --- |
| **Orchestrator & Arbiter** | `antigravity` | `gemini-4-neon` · `high` | Distill chat and references into briefs, confirm high-impact plans, integrate worktrees, and triage review findings. |
| **Atomic Builder (Pure Coding)** | `codex` | `gpt-6.3-astra` · `high` (hard coding: `xhigh`) | Write code, apply targeted P0/P1 fixes, and pass deterministic gates from an unambiguous brief. |
| **Read-Only Researcher & Thinker** | `antigravity` | `gemini-4-neon` · `high` / `xhigh` | Map large repositories with CodeGraph (`high`) or untangle unclear requirements, architecture trade-offs, and cross-module root causes (`xhigh`). |
| **Deep Logic & Plan Reviewer** | `codex` | `gpt-6.3-astra` · plan critique `high` (`xhigh` for core concurrency/security/major refactors); code review `xhigh` (`max` only for high-risk L-tier core concurrency/security) | Fresh read-only pass: stress-tests complex plans before coding (premises, races, edge cases, missing callers, over-engineering) and audits diffs for logic, races, security, performance, and test gaps. |
| **Cross-Family Global Reviewer** | `antigravity` | `gemini-4-neon` · `high` (deep: `xhigh`) | Fresh read-only pass for spec compliance, cross-module implicit contracts, architecture coherence, over-engineering, and doc/UI drift. |
| **UI Designer** | `antigravity` | `gemini-4-neon` · `high` (deep: `xhigh`) | Set the visual direction and deliver a repo-anchored design spec or a renderable Golden Page visual prototype + Token CSS before engineering. |
| **Visual Aesthetic Reviewer** | `codex` | `gpt-6.3-astra` · `high` (deep: `xhigh`) | Independently inspect `1440px`/`390px` rendered captures with a different model family from the actual design author (recommend a third family like Claude via `~/.t3/agent-teams.json`). |

- **Top-level compatibility:** Claude lead sessions delegate implementation to the `builder`. Codex lead sessions can implement single-track changes directly and fan out independent modules to `builder` workers in separate worktrees.
- **Prototype-first UI direction & visual polish:** The lead handles styling tweaks, missing interaction states, and views that reuse locked repo tokens or the frozen Golden Page. Stage A delegates greenfield sites, Golden Page direction, major redesigns, new visual directions, and heavy UI skills (`design-taste-frontend` / `ui-ux-pro-max`) to a fresh `designer` (`role: "design"`, `isolation: "shared"`). Routine redesigns return a read-only spec with style anchors, per-screen visual subjects, quantitative typography, and an upfront Anti-Slop banlist; **greenfield sites, Golden Pages, and hero visual pages default to Prototype-First mode**, allowing `designer` to author a renderable visual prototype and real Token CSS in a scoped path (with full asset/browser checks when `design-taste-frontend` is installed), freeze captures, and hand the exact visual baseline to `builder` for engineering. Stage B (`visual_reviewer`, read-only) runs **by default** on greenfield sites, Golden Pages, and major redesigns using real `1440px`/`390px` renders. Check model families against the actual design author (and verify prototype fidelity in the lead if `visual_reviewer` shares a family with `builder`). Glaring AI-slop, weak hierarchy, or prototype-fidelity drift can be graded `P1`, and visual findings receive an **independent 1-round visual polish + re-capture** budget separate from code-review fixes. [UI playbook](skills/agent-teams/references/ui-playbook.md)

## How it prevents context rot

1. **Three-tier exploration, thinking, and gated plan critique.**
   - For a small local fix, the lead edits and verifies directly. For a routine feature, send a focused brief to the builder.
   - Keep the [implementation brief](skills/agent-teams/references/task-templates.md#3-原子实施--builder) scoped to relevant entry points and constraints. Turn accepted risks into regression steps, observable outcomes and checks. Match each to assertions and results before final review. Give independent reviewers the original requirements, acceptance conditions and frozen changes without earlier conclusions.
   - [Reuse test fixtures](skills/agent-teams/references/task-templates.md#测试环境与夹具复用) from nearby tests with fresh state per case. Check named inputs and configuration differences when needed. If setup fails, identify which assertions never ran.
   - Builders [check scope and regressions](skills/agent-teams/references/task-templates.md#交付前自检) using existing evidence. The lead can run `node skills/agent-teams/scripts/review-brief.mjs --digest` for a zero-dependency freeze digest, or generate a full [shared review brief](skills/agent-teams/references/task-templates.md#共用审查材料) with Git changes, caller hints, gate evidence and gaps for independent reviewers.
   - The [routine M fast path](skills/agent-teams/SKILL.md#常规-m-快速路径) covers localized changes with known test entry points. Keep the default effort and independent review. For handoffs, optionally [capture a gate receipt](skills/agent-teams/references/task-templates.md#采集验证回执) and confirm the latest attempt and actual coverage.
   - **Parallel research.** Use `researcher` for routine solo exploration, broad searches, long logs and web research. For two or more complementary or diagnostic investigations in parallel, or a high-risk read-only assessment, split across model families by default. Keep broad or web research with `researcher` and reuse the resolved `logic_reviewer` for source, protocol and boundary analysis (`plan_critique` for routine work, `plan_critique_high_risk` for deep analysis). Both use `role: "research"` and `isolation: "shared"`. Mechanical shards may share a model. Check that the actual plan author and pre-code critic come from different families, including after fallbacks.
   - **Unclear requirements, complex trade-offs, or deep cross-module root causes:** Use Neon XHigh for the `researcher` task to lock down the plan and interface boundaries.
   - **Gated pre-code adversarial plan critique (max 1 round).** Run critique for complex or high-risk implementation plans developed during deep research, or when a plan changes interactions between core modules, public APIs, protocols, schemas, concurrent state machines, auth or security boundaries, or multi-lane `worktree` slice contracts, or when the user requests plan review. If research resolves to a clearly localized S-tier change, routine single-module M-tier change, or read-only findings and no other trigger applies, skip critique by default. Use a fresh read-only Astra pass (`high` by default, `xhigh` for core concurrency/security/major refactors, 6–10 tool calls) to challenge premises, catch edge cases, races, and missing callers, and test whether a simpler plan would suffice. Codex-authored plans route to Neon High (or `xhigh` for core concurrency/security/major refactors). The lead verifies each objection against code and revises the brief in place within the single round. Whether or not critique runs, the lead uses a 3–5 line summary to confirm the direction with the user before implementation for breaking changes, public API/schema changes, new heavy dependencies, or material disagreements about the implementation approach.
2. **Code-evidence grounding and premise-conflict fast-fail.**
   - Every symbol, interface, and dependency in research output must cite an actual `file:line` read or verified CodeGraph result; unverified assumptions are marked `待证` and stay with the lead.
   - If actual source code or compiler/typecheck diagnostics contradict a brief premise, the `builder` stops immediately on the first conflict and reports concrete evidence instead of guessing or hacking around it.
3. **Zero-pollution CodeGraph preflight and handoffs.**
   - Before the first `delegate_task` in any code repository (including read-only architecture evaluations, implementation, and reviews), the lead runs the bundled [ensure-codegraph.ps1](skills/agent-teams/scripts/ensure-codegraph.ps1) / [ensure-codegraph.sh](skills/agent-teams/scripts/ensure-codegraph.sh) preflight. The standard preflight writes an anchored root exclude pattern into the repo's local Git exclude file (`git rev-parse --git-path info/exclude`) **before** running non-interactive `codegraph init --yes --local-only` (with automatic Git hook installation disabled in watch-disabled environments), keeping `git status`, `git diff`, Git hooks, and shared `.gitignore` completely clean. Before M/L-tier reviews, the lead runs `-Sync` / `--sync` and records the status in the mandatory `CodeGraph:` template handoff field; delegates prefer `codegraph_explore` MCP and fall back directly to read-only CLI (`explore / node / callers / impact / affected`) whenever a host truncates MCP tool budgets.
   - If the user explicitly forbids **all disk writes**, pass `-ReadOnly` / `--read-only` to check only for an existing index, including before review. This performs no writes and is mutually exclusive with `-Sync` / `--sync`.
4. **Shared-first implementation and worktree handoffs.**
   - [Check dependencies and expected savings](skills/agent-teams/references/task-templates.md#独立验收与并行收益) before splitting. Keep each change with its regression tests. Compare the sum of ready tasks' durations minus the longest one against extra setup, contention and integration time. Serialize only the checks that need exclusive resources when each slice can be verified independently.
   - Use `shared` by default for single-track, dependent or build-intensive tasks. Use `worktree` only for 2–3 independent writers that need to run concurrently, have a committed base and available dependencies, and save enough time to justify checkout, cold builds and extra memory. Limit heavy builds to two concurrent workers.
   - Leave `shared` edits in place. After checks pass, each isolated builder commits locally and reports `worktreePath`, `branch` and `commit SHA` without pushing. The lead integrates in dependency order and runs the combined checks.
   - Audit one repository against a trusted full branch ref with Node.js 20+ and Git. Run [audit-worktrees.ps1](skills/agent-teams/scripts/audit-worktrees.ps1) with `-RepoPath . -BaseRef refs/heads/main -Json` or [audit-worktrees.sh](skills/agent-teams/scripts/audit-worktrees.sh) with `--repo . --base-ref refs/heads/main --json`. Both scripts are read-only. By default only `t3/` branches under `~/.t3/worktrees` qualify. [Review each candidate and get confirmation](skills/agent-teams/references/task-templates.md#worktree-合回审计与安全确认回收-sop) before removing a worktree.
5. **Deterministic gates before post-code review, bounded fixes after.**
   - Each implementation slice and the integrated changes pass applicable `build`, `typecheck`, `lint`, and `test` gates before post-code review begins. Pre-code plan critique runs independently with its own budget and round limit. Standalone reviews stay read-only and report pre-existing gate failures alongside findings.
   - [Locate the first failure](skills/agent-teams/references/task-templates.md#首次失败与定向修复). After independent review, the lead [checks the original trigger](skills/agent-teams/references/task-templates.md#审查发现的复现与回归), fixes verified blockers within scope, reruns relevant checks and arranges further review according to risk. Stop on two consecutive failures of the same kind or an edit loop. Only formal contracts require tracking repair and review rounds.
   - Use optional [review snapshots](skills/agent-teams/references/task-templates.md#增量验证与复审) to compare two rounds of changes. Keep independent reviewers and restore full coverage when impact is unclear. [Offline cost analysis](evals/README.md#复审与返工成本) reports cumulative run time and time with overlaps removed.

## Review routing and safeguards

### Tiered review matrix

Choose the tier by behavior, impact and verification difficulty. File type and package count are only clues. Check for L first. Use S only when the change is demonstrably low risk and easy to verify. Otherwise use M. A configuration comment or the same typo across packages can be S. A change to a core state machine stays L even in a single file.

| Tier | Scope | Review topology |
| --- | --- | --- |
| **S** | Small, low-risk change with a direct check | Lead verifies raw diff and gate output directly — no review delegate. |
| **M** | Local behavior change with bounded impact and focused regression coverage | For routine M changes, one independent `logic_reviewer` reviews the diff and the lead verifies the findings. Authorized Astra-only work keeps that single review. Formal CLI contracts retain their stricter reviewer requirements. |
| **L** | Changes to public APIs, protocols, shared contracts, security, redaction, authentication, core concurrency or architecture, interacting modules, complex refactors, high-impact failures that are hard to verify, or a requested full review | **Astra** (`xhigh` by default, up to `max` only for high-risk core concurrency or security review) and **Neon** (`high` by default, `xhigh` for high-risk core architecture/concurrency/security or complex refactors) run independent parallel blind reviews on the same spec and diff. The lead deduplicates, verifies, and triages findings. |

When explicitly requested, an opt-in anti-anchoring serial re-review runs Neon High (or `xhigh` for high-risk changes) after Astra (Neon records independent findings from raw diff first, then reads Astra's report out-of-band via `childThreadId` or an external scratch path).

### Subagent stall guardrails

- **Bounded non-interactive execution:** Every brief forbids interactive prompts and unbounded blocking commands (e.g., `git --no-pager`, no unguarded watch/dev servers).
- **Stop after two failures.** Leads and delegates verify one item before running a batch. Two consecutive failures of the same kind on a tool, command, gate or batch, or an A–B edit loop, require an immediate report of attempts, exact error, likely cause and decision needed.
- **No-polling recovery SOP:** Normal execution follows T3 Code async wakeups with zero `task_status` polling or `sleep` loops. When a user flags a suspected stall, the lead runs a single `t3_thread_read(..., view: "activity", limit: 6)` check; if stuck on `Provider retry` or looping, it calls `task_cancel`, tightens scope, and dispatches a fresh `delegate_task`.
- **Review convergence guardrails:** Astra defaults to `xhigh` for M-tier and routine L-tier reviews and can rise to `max` only for high-risk L-tier core concurrency or security review. Give each reviewer an explicit list of core files and exclusions for generated artifacts, large snapshots or samples, lockfiles, and `node_modules`. Reviewers batch read-only commands, ignore global or third-party review skills such as `code-review`, and stop when the required checks are complete. For routine M, start with up to 3 batched reads covering the diff, direct callers and regressions. If evidence is incomplete, continue within the overall 10–15 call budget. Report any gaps and escalate broader risks to L. Each L reviewer traces one counterexample, following state transitions or consumer-visible effects. Prioritize suspected P0/P1 blockers when allocating the tool-call budget. Note confirmed low-impact P2 items or mark them unverified without spending extra tool rounds.

## Installation and quick start

Run a non-mutating preview first, then install:

```powershell
# Windows (PowerShell 5.1 / 7)
pwsh -File .\scripts\install.ps1 -DryRun
pwsh -File .\scripts\install.ps1
```

```bash
# macOS / Linux
bash ./scripts/install.sh --dry-run
bash ./scripts/install.sh
```

| Flag (PowerShell / Bash) | Effect |
| --- | --- |
| `-Targets` / `--targets` | Comma-separated targets: `gemini`, `claude`, `codex`, `agents` (default all four), plus opt-in `t3-antigravity`. |
| `-Destination` / `--dest` | Explicit install path(s); runs standalone unless named targets are also passed. |
| `-Mode` / `--mode` | `Auto` (default), `Link`, or `Copy`. |
| `-Force` / `--force` | Replace existing directories or different links after moving the old copy to an out-of-scan backup. |
| `-DryRun` / `--dry-run` | Preflight all targets and print planned actions with zero filesystem or npm writes. |
| `-InitConfig` / `--init-config` | Optionally initialize `~/.t3/agent-teams.json` (or `T3_AGENT_TEAMS_CONFIG`). Honors `-DryRun` / `--dry-run` and preserves any existing config even with `-Force` / `--force`. |
| `-SkipCodeGraph` / `--skip-codegraph` | Skip `@colbymchenry/codegraph` setup. |
| `-InstallRoutingRules` / `--install-routing-rules` | Opt in to global rules that route complex top-level tasks to `$agent-teams`. Only mapped targets (`codex`, `claude`, `gemini`, `t3-antigravity`) receive rules. The installer skips `agents` and standalone `-Destination` / `--dest` paths. Works independently of `-SkipCodeGraph` / `--skip-codegraph`. |

### Target paths and Windows Antigravity behavior

| Target | Install path | Windows `-Mode Auto` |
| --- | --- | --- |
| `gemini` | `~/.gemini/config/skills/agent-teams` | `Copy` (real directory) |
| `t3-antigravity` | `~/.t3/userdata/providers/antigravity/<id>/config/skills/agent-teams` | `Copy` (real directory) |
| `claude` | `~/.claude/skills/agent-teams` (`CLAUDE_CONFIG_DIR` overrides `~/.claude`) | `Link` (junction) |
| `codex` | `~/.codex/skills/agent-teams` (`CODEX_HOME` overrides `~/.codex`) | `Link` (junction) |
| `agents` | `~/.agents/skills/agent-teams` | `Link` (junction) |

- **Why `Auto` copies Antigravity targets on Windows:** Antigravity's Windows skill scanner silently skips junction (`ReparsePoint`) folders inside `config/skills/`. On macOS and Linux, `--mode auto` creates symlinks.
- **Safe out-of-scan backups:** `-Force` / `--force` moves replaced entries to a timestamped backup in the sibling `<parent>-backup/` directory (`../skills-backup/` for named targets; `.agent-teams-backup/` under a filesystem root) so agents never discover duplicate `SKILL.md` files.
- **Global CodeGraph rule alignment:** Unless `-SkipCodeGraph` / `--skip-codegraph` is set, the installers run `codegraph install` and atomically update only the single skip sentence inside `<!-- CODEGRAPH_START --> ... <!-- CODEGRAPH_END -->` in `~/.gemini/GEMINI.md`, `CLAUDE.md` (respecting `CLAUDE_CONFIG_DIR`), and `AGENTS.md` (respecting `CODEX_HOME`) while preserving symlinks, file permissions, and UTF-8 BOM. Existing v1.0.0 users should rerun the installer once (passing `-Force` / `--force` for `Copy` targets such as default Windows `gemini` / `t3-antigravity`, which moves the previous copy to the out-of-scan backup directory) to pick up this alignment.
- **T3 Code MCP registration:** Register `codegraph` in T3 Code MCP settings or via `t3_mcp_server_update` with command `codegraph` and args `serve --mcp --no-telemetry` (on Windows with npm, you can also use `node` with the absolute path to `node_modules/@colbymchenry/codegraph/npm-shim.js` under `npm prefix -g`).

Use a [short handoff](skills/agent-teams/references/task-templates.md#子任务短回报) for delegated work. Start with `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` or `BLOCKED`, then give evidence and any open concerns. The lead still verifies acceptance.

### Routine review cost

Routine M changes keep one independent logic review at XHigh by default. When the user explicitly requests a lower-cost review and focused regressions are available, select `logic_reviewer.modes.routine_review` (built-in High). Use the actual candidate's base options if that mode is absent. Plan reviews, L and formal contracts retain their existing requirements. [Reuse verified results](skills/agent-teams/references/task-templates.md#验证复用条件) within a run while keeping integration checks.

## Recover long tasks

Default S/M/L workflows use T3 directly. The Rust CLI is optional. Use the [skill](skills/agent-teams/SKILL.md) to pick Category checks for a brief, even without a run. For example, combine WASM ownership checks with concurrency checks for worker cancellation.

- Start with the [handoff checklist](skills/agent-teams/references/checkpoints.md#交接与接手). Reconcile pending work before dispatching again. For saved checkpoints, `agent-teams resume --thread THREAD --run RUN --spec SPEC --brief` shows the latest task decisions and outstanding checks. Omit `--brief` for the evidence history. Add [runtime controls](skills/agent-teams/references/runtime.md) to share capacity or cooldowns across sessions.
- For explicitly requested [formal acceptance](skills/agent-teams/references/delivery.md), freeze a contract before editing. Existing contracts keep their original evidence and budget rules.
- [Project notes and historical metrics](skills/agent-teams/references/insights.md) are opt-in. Install the CLI from this repository with `cargo install --locked --path crates/agent-teams-cli` (Rust 1.89+).
- For projects using notes, `agent-teams knowledge recall --role orchestrator --id-prefix verify. --source Cargo.toml` finds relevant verification commands. Repeat `--source` to match any named file. Recall checks every source of each selected note and returns only IDs for stale entries. Check and rerun applicable commands in the current environment.

## Customize the preset

Create `~/.t3/agent-teams.json` with `-InitConfig` / `--init-config` during installation, or run these commands from the checkout to initialize and validate it.

```powershell
.\skills\agent-teams\scripts\resolve-models.ps1 -Init
.\skills\agent-teams\scripts\resolve-models.ps1 -Check -RepoPath .
```

```bash
bash ./skills/agent-teams/scripts/resolve-models.sh --init
bash ./skills/agent-teams/scripts/resolve-models.sh --check --repo .
```

For a temporary outage, add `"temporary": {"disabledModels":["antigravity/gemini-helium"],"expiresAt":"2026-12-28T00:00:00Z"}` to block one broken model, or `"disabledProviders":["antigravity"]` to block an entire provider in the user config (omitting `expiresAt` emits `noExpiry=true` as a reminder). Optionally add `"profile":"astra-only"` inside that block to pin every role to Astra. Set `"allowSameFamilyReview":true` separately only if you accept same-family reviews. Remove the block to restore routing. See [temporary routing](presets/custom-models.md) for expiry and per-task flags.

The file supports all seven roles. Override only the roles you need. Replace `your-codex-review-model` with a supported model that accepts the inherited Codex options. Omit `fallbacks` if you do not want a fallback. The [JSON Schema](skills/agent-teams/schemas/models.schema.json) supports editor validation.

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

The skill reads the config at runtime, including with a Windows Copy install. `T3_AGENT_TEAMS_CONFIG` can point to a different user config. The user config is trusted by default and can pre-authorize fallbacks. Repository overrides in `.t3-agent-teams.json` or `.t3-agent-teams.local.json` require explicit user approval before use. Check provider, model and option support with `orchestrator_capabilities` before the first delegation.

- [Default T3 Code preset](presets/gemini-gpt-default.md)
- [Custom model mapping guide](presets/custom-models.md)

## Documentation

- [Main orchestration skill (`SKILL.md`)](skills/agent-teams/SKILL.md)
- [Delegation and review templates](skills/agent-teams/references/task-templates.md)
- [UI & website orchestration playbook](skills/agent-teams/references/ui-playbook.md)
- [Default model preset](presets/gemini-gpt-default.md)
- [Custom model guide](presets/custom-models.md)
- [Real-machine evaluation & telemetry harness (`evals/`)](evals/README.md)
- [Real-machine benchmarks & ablation report (`evals/BENCHMARKS.md`)](evals/BENCHMARKS.md)
- [Changelog](CHANGELOG.md)

## License and acknowledgements

- Released under the [MIT License](LICENSE).
- Inspired by:
  - [obra/superpowers](https://github.com/obra/superpowers) — skill-driven engineering discipline and two-stage reviews.
  - [EveryInc/compound-engineering-plugin](https://github.com/EveryInc/compound-engineering-plugin) — parallel specialized review lenses.
  - [code-yeongyu/oh-my-openagent](https://github.com/code-yeongyu/oh-my-openagent) — heterogeneous multi-model role routing.
  - [github/spec-kit](https://github.com/github/spec-kit) — spec-first acceptance criteria.
  - [gsd-build/get-shit-done](https://github.com/gsd-build/get-shit-done) — anti-context-rot atomic subagent phases.
  - [colbymchenry/codegraph](https://github.com/colbymchenry/codegraph) — lightweight local Tree-sitter code knowledge graph (MIT).

## Contribute

Issues and pull requests are welcome. Before opening a PR, check PowerShell 5.1 AST parsing and `bash -n` for the installers, `ensure-codegraph.ps1` / `.sh`, `resolve-models.ps1` / `.sh`, and `audit-worktrees.ps1` / `audit-worktrees.sh` on their respective platforms. Check LF on all Bash scripts, validate `skills/agent-teams/schemas/models.schema.json` as Draft 7, run both resolvers in check mode, and verify Markdown links and anchors.

| Path | Role |
| --- | --- |
| `skills/agent-teams/SKILL.md` | Core orchestration rules with on-demand references (≤ 120 lines and ≤ 7,500 characters) |
| `skills/agent-teams/references/` | On-demand delegation, review, stall SOP, and UI templates |
| `skills/agent-teams/scripts/` | Cross-platform CodeGraph preflight (`ensure-codegraph`), runtime model resolution (`resolve-models`), and read-only worktree audits (`audit-worktrees.ps1` / `audit-worktrees.sh`) |
| `skills/agent-teams/schemas/` | JSON Schema for external model configuration |
| `presets/` | Default T3 Code preset and custom model mapping guide |
| `scripts/` | Cross-platform PowerShell and Bash installers with CodeGraph setup |
| `evals/` | Zero-dependency transcript telemetry extractor, Tier R review benchmark, and A/B scorer |
| `assets/` | Adaptive dark/light SVG logo marks, app icon, and workflow diagrams |

---

t3-agent-teams © 2026 t3-agent-teams contributors
