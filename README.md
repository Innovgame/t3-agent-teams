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
  <a href="https://github.com/Innovgame/t3-agent-teams/tags"><img alt="version" src="https://img.shields.io/github/v/tag/Innovgame/t3-agent-teams?color=0891b2&label=version"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/github/license/Innovgame/t3-agent-teams?color=141518"></a>
  <a href="skills/agent-teams/SKILL.md"><img alt="harness" src="https://img.shields.io/badge/harness-T3%20Code-0ea5e9"></a>
  <a href="https://www.npmjs.com/package/@colbymchenry/codegraph"><img alt="codegraph" src="https://img.shields.io/badge/codegraph-MIT-22c55e"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/workflow-dark.svg" />
    <img alt="t3-agent-teams orchestration architecture showing Lead Neon High, optional Read-Only Neon Thinker, Pure Coding Sol High, and Tiered Blind Review with Astra (XHigh by default, up to Max for high-risk L-tier core concurrency or security) and Neon XHigh" src="assets/workflow-light.svg" />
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

The bundled skill and templates are written in Chinese, with [SKILL.md](skills/agent-teams/SKILL.md) kept to 69 lines for token efficiency. Summaries and task outputs follow the user's conversation language.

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

- **Pure separation of thinking and coding.** Gemini 4 Neon handles long-context orchestration, isolated repository research, and architectural reasoning. Codex `gpt-6.2-sol` stays focused purely on writing code, targeted fixes, and deterministic verification.
- **Zero context rot across long sessions.** Large repository discovery, heavy UI skills, and code reviews run in disposable fresh-context delegates so neither the lead nor coding workers accumulate stale logs or search noise.
- **CodeGraph-grounded handoffs.** Research tasks query a lightweight local Tree-sitter graph (`@colbymchenry/codegraph`, MIT) with a single MCP schema (`codegraph_explore`), anchoring every symbol and blast radius to verified `file:line` evidence.
- **Orthogonal blind review.** On L-tier changes, Astra reviews logic, concurrency, and security while `Neon XHigh` independently reviews the spec, architecture, and contracts in parallel. Astra defaults to `xhigh` and can rise to `max` only for high-risk L-tier core concurrency or security review.

## Default model lineup

The default preset uses three models across five specialized roles:

| Role | Provider | Model & Effort | Responsibility |
| --- | --- | --- | --- |
| **Orchestrator & Arbiter** | `antigravity` | `gemini-4-neon` · `high` | Distill chat and references into briefs, confirm high-impact plans, integrate worktrees, and triage review findings. |
| **Read-Only Researcher & Thinker** | `antigravity` | `gemini-4-neon` · `high` / `xhigh` | Map large repositories with CodeGraph (`high`) or untangle unclear requirements, architecture trade-offs, and cross-module root causes (`xhigh`). |
| **Atomic Builder (Pure Coding)** | `codex` | `gpt-6.2-sol` · `high` (hard coding: `max`) | Write code, apply targeted P0/P1 fixes, and pass deterministic gates from an unambiguous brief. Never uses `xhigh`. |
| **Deep Logic Reviewer** | `codex` | `gpt-6.2-astra` · `xhigh` by default, up to `max` only for high-risk L-tier core concurrency or security review | Fresh read-only pass on diff and touched files for logic defects, edge cases, state races, security, performance, and test gaps. |
| **Cross-Family Global Reviewer** | `antigravity` | `gemini-4-neon` · `xhigh` | Fresh read-only pass for spec compliance, cross-module implicit contracts, architecture coherence, over-engineering, and doc/UI drift. |

- **Top-level compatibility:** Claude lead sessions delegate implementation to Sol; Codex lead sessions can implement single-track changes directly and fan out independent modules to Sol `worktree` workers.
- **Isolated UI direction:** Any lead settles styling tweaks, missing interaction states, and existing-token / frozen Golden Page views inline before sending code edits to Sol. Greenfield sites, Golden Page direction, major redesigns, new visual direction, or tasks needing optional heavy UI skills (`design-taste-frontend` / `ui-ux-pro-max`) delegate to a fresh read-only Neon `role: "design"` child (`high` default, `xhigh` for full design systems) that returns a 40–60 line repo-anchored spec; optional post-build visual audits run as a separate stateless task within the user's browser scope. See [UI playbook](skills/agent-teams/references/ui-playbook.md).

## How it prevents context rot

1. **Three-tier exploration, thinking, and coding route.**
   - **Clear, localized change:** The Neon High lead writes the coding brief directly for Sol High — zero extra hop.
   - **Unfamiliar large repository or long logs:** Delegate a fresh read-only Neon High task (`role: "research"`, `isolation: "shared"`) to map files, callers, callees, and blast radius with CodeGraph.
   - **Unclear requirements, complex trade-offs, or deep cross-module root causes:** Escalate research to Neon XHigh to lock down the plan and interface boundaries. For breaking changes, public API/schema changes, heavy new dependencies, or multi-route trade-offs, the lead confirms a 3–5 line summary with the user before dispatching code edits.
2. **Code-evidence grounding and premise-conflict fast-fail.**
   - Every symbol, interface, and dependency in research output must cite an actual `file:line` read or verified CodeGraph result; unverified assumptions are marked `待证` and stay with the lead.
   - If actual source code or compiler/typecheck diagnostics contradict a brief premise, Sol stops immediately on the first conflict and reports concrete evidence instead of guessing or hacking around it.
3. **Zero-pollution CodeGraph preflight and handoffs.**
   - Before the first `delegate_task` in any code repository (including read-only architecture evaluations, implementation, and reviews), the lead runs the bundled [ensure-codegraph.ps1](skills/agent-teams/scripts/ensure-codegraph.ps1) / [ensure-codegraph.sh](skills/agent-teams/scripts/ensure-codegraph.sh) preflight. It writes an anchored root exclude pattern into the repo's local Git exclude file (`git rev-parse --git-path info/exclude`) **before** running non-interactive `codegraph init --yes --local-only` (with automatic Git hook installation disabled in watch-disabled environments), keeping `git status`, `git diff`, Git hooks, and shared `.gitignore` completely clean. Before M/L-tier reviews, the lead runs `-Sync` / `--sync` and records the status in the mandatory `CodeGraph:` template handoff field; delegates prefer `codegraph_explore` MCP and fall back directly to read-only CLI (`explore / node / callers / impact / affected`) whenever a host truncates MCP tool budgets.
4. **Atomic slicing with capped `worktree` handoffs.**
   - Fan out 2–3 disjoint modules to concurrent `isolation: "worktree"` Sol workers (hard cap: 3). Each `worktree` worker passes gates, creates a local atomic commit, and reports its branch and commit SHA without pushing; the lead integrates slices in order and verifies the combined build before review.
5. **Deterministic gates before review, bounded fixes after.**
   - Every implementation slice passes applicable `build`, `typecheck`, `lint`, and `test` gates before review begins (standalone reviews stay read-only and report pre-existing gate failures alongside findings).
   - Tiny 1–3 line fixes are applied directly by the lead; confirmed P0/P1 fixes go to a fresh short-context Sol worker (`high` default, `max` only for hard fixes). Hard convergence cap: **1 automated fix round + 1 incremental re-review**.

## Review routing and safeguards

### Tiered review matrix

| Tier | Scope | Review topology |
| --- | --- | --- |
| **S** | Single-file fix or tiny localized edit | Lead verifies raw diff and gate output directly — no review delegate. |
| **M** | Routine feature, localized multi-file edit, or medium bugfix within a single package or module | One fresh read-only **Astra XHigh** review. When the Codex lead implements the change directly on a single track, add a parallel cross-family blind review by **Neon XHigh**. The lead arbitrates. |
| **L** | L is mandatory for any change that crosses ≥2 packages/core modules, integrates multiple parallel slices/waves, touches public APIs/protocols/config/contracts/generators or security-sensitive/auth/redaction boundaries, affects core architecture, involves a complex refactor, or is subject to a user-requested full review. Never downgrade to M. | **Astra** (`xhigh` by default, up to `max` only for high-risk core concurrency or security review) and **Neon XHigh** run independent parallel blind reviews on the same spec and diff. The lead deduplicates, verifies, and triages findings. |

When explicitly requested, an opt-in anti-anchoring serial re-review runs Neon XHigh after Astra (Neon records independent findings from raw diff first, then reads Astra's report out-of-band via `childThreadId` or an external scratch path).

### Subagent stall guardrails

- **Bounded non-interactive execution:** Every brief forbids interactive prompts and unbounded blocking commands (e.g., `git --no-pager`, no unguarded watch/dev servers).
- **2-strike self-circuit-breaker:** Two consecutive failures on the same command/gate or an A–B edit loop trigger an immediate structured blocker report (`attempted fixes / exact error / root-cause hypothesis / decision needed`).
- **No-polling recovery SOP:** Normal execution follows T3 Code async wakeups with zero `task_status` polling or `sleep` loops. When a user flags a suspected stall, the lead runs a single `t3_thread_read(..., view: "activity", limit: 6)` check; if stuck on `Provider retry` or looping, it calls `task_cancel`, tightens scope, and dispatches a fresh `delegate_task`.
- **Review convergence guardrails:** Astra defaults to `xhigh` for M-tier and routine L-tier reviews and can rise to `max` only for high-risk L-tier core concurrency or security review. Give each reviewer an explicit list of core files and exclusions for generated artifacts, large snapshots or samples, lockfiles, and `node_modules`. Reviewers batch read-only commands, ignore global or third-party review skills such as `code-review`, and report within a budget of 10–15 tool calls. Prioritize suspected P0/P1 blockers when allocating the tool-call budget. Note confirmed low-impact P2 items or mark them unverified without spending extra tool rounds.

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
| `-SkipCodeGraph` / `--skip-codegraph` | Install skill files only and skip `@colbymchenry/codegraph` setup. |

### Target paths and Windows Antigravity behavior

| Target | Install path | Windows `-Mode Auto` |
| --- | --- | --- |
| `gemini` | `~/.gemini/config/skills/agent-teams` | `Copy` (real directory) |
| `t3-antigravity` | `~/.t3/userdata/providers/antigravity/<id>/config/skills/agent-teams` | `Copy` (real directory) |
| `claude` | `~/.claude/skills/agent-teams` | `Link` (junction) |
| `codex` | `~/.codex/skills/agent-teams` | `Link` (junction) |
| `agents` | `~/.agents/skills/agent-teams` | `Link` (junction) |

- **Why `Auto` copies Antigravity targets on Windows:** Antigravity's Windows skill scanner silently skips junction (`ReparsePoint`) folders inside `config/skills/`. On macOS and Linux, `--mode auto` creates symlinks.
- **Safe out-of-scan backups:** `-Force` / `--force` moves replaced entries to a timestamped backup in the sibling `<parent>-backup/` directory (`../skills-backup/` for named targets; `.agent-teams-backup/` under a filesystem root) so agents never discover duplicate `SKILL.md` files.
- **Global CodeGraph rule alignment:** Unless `-SkipCodeGraph` / `--skip-codegraph` is set, the installers run `codegraph install` and atomically update only the single skip sentence inside `<!-- CODEGRAPH_START --> ... <!-- CODEGRAPH_END -->` in `~/.gemini/GEMINI.md`, `CLAUDE.md` (respecting `CLAUDE_CONFIG_DIR`), and `AGENTS.md` (respecting `CODEX_HOME`) while preserving symlinks, file permissions, and UTF-8 BOM. Existing v1.0.0 users should rerun the installer once (passing `-Force` / `--force` for `Copy` targets such as default Windows `gemini` / `t3-antigravity`, which moves the previous copy to the out-of-scan backup directory) to pick up this alignment.
- **T3 Code MCP registration:** Register `codegraph` in T3 Code MCP settings or via `t3_mcp_server_update` with command `codegraph` and args `serve --mcp --no-telemetry` (on Windows with npm, you can also use `node` with the absolute path to `node_modules/@colbymchenry/codegraph/npm-shim.js` under `npm prefix -g`).

## Customize the preset

Check supported providers and options with `orchestrator_capabilities` before your first delegation, then map the five roles onto any models you prefer while keeping fresh-context isolation, evidence grounding, and disjoint write scopes intact.

- [Default T3 Code preset](presets/gemini-gpt-default.md)
- [Custom model mapping guide](presets/custom-models.md)

## Documentation

- [Main orchestration skill (`SKILL.md`)](skills/agent-teams/SKILL.md)
- [Delegation and review templates](skills/agent-teams/references/task-templates.md)
- [UI & website orchestration playbook](skills/agent-teams/references/ui-playbook.md)
- [Default model preset](presets/gemini-gpt-default.md)
- [Custom model guide](presets/custom-models.md)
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

Issues and pull requests are welcome. Before opening a PR, verify PowerShell 5.1 AST parsing, `bash -n`, LF line endings on all `*.sh` scripts (`scripts/install.sh` and `skills/agent-teams/scripts/ensure-codegraph.sh`), and Markdown link integrity.

| Path | Role |
| --- | --- |
| `skills/agent-teams/SKILL.md` | Compact core orchestration skill (kept ≤ 70 lines) |
| `skills/agent-teams/references/` | On-demand delegation, review, stall SOP, and UI templates |
| `skills/agent-teams/scripts/` | Idempotent cross-platform CodeGraph preflight scripts (`ensure-codegraph.ps1` / `.sh`) |
| `presets/` | Default T3 Code preset and custom model mapping guide |
| `scripts/` | Cross-platform PowerShell and Bash installers with CodeGraph setup |
| `assets/` | Adaptive dark/light SVG logo marks, app icon, and workflow diagrams |

---

t3-agent-teams © 2026 t3-agent-teams contributors
