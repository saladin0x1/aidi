# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

`AGENTS.md` (imported above) is the authoritative rule set: mission, forensic invariants, trust boundaries, dependency direction, audit and testing standards, and when an ADR is required. This file adds commands and cross-file architecture. If the two disagree, `AGENTS.md` wins. Before changing anything under `engine/aidi/`, also read `engine/aidi/AGENTS.md` (macOS-only scope, Aïdi identity rules, no CI/release/cross-platform code).

## Commands

Node.js 22.19 or newer is required (`scripts/aidi-dev.zsh` pins the locally validated nvm Node 22.21.1). There are **two independent npm installs**: the root workspace (`packages/*`, `apps/cli`) and the engine fork (`engine/aidi/`, its own workspaces and lockfile; install there with `npm install --ignore-scripts`).

From the repository root:

```text
npm run build    # core -> tool-adapters -> cli, in that order
npm test         # runs build first, then vitest in core, tool-adapters, cli, then the gate and VM tests in the engine
npm run check    # tsc --noEmit per root package, then check:engine
npm run build:vmd  # build and ad-hoc sign apps/vmd/bin/aidi-vmd (Swift, macOS only; not part of build)
```

`check:engine` runs Biome with `--write` inside `engine/aidi/`, so it **reformats engine sources in place**. Inspect `git diff` afterwards.

Single file or single test:

```text
npm run test --workspace @aidi/core -- test/policy.test.ts -t "deny"
cd engine/aidi/packages/forensic-agent && npx vitest --run test/args.test.ts
```

Engine fork (`cd engine/aidi`): `npm run check` (Biome write + tsc), `npm run build` (ordered package build ending in the `packages/forensic-agent/dist/bundle/cli.js` bundle), `npm test`. Engine tests run with `AIDI_OFFLINE=1`; a test that needs network must opt in through `allowNetwork()` from `packages/forensic-agent/test/test-network-env.ts`.

Running:

- `scripts/aidi-dev.zsh` runs the engine from TypeScript source (no build) with repo-local `.aidi/agent` and `.aidi/sessions`, provider credentials stripped (`--no-env`), `--offline`, read-only tools (`read,grep,find,ls`), and no extensions, MCP, skills, or context files.
- `node apps/cli/dist/cli.js case <command>` runs the built case CLI, `… vm capabilities` asks the built helper for its capability report, `… vm image bake <recipe>` bakes a golden image, and `… vm boot-check <recipe>` boots and destroys a real guest. Any other argument is passed to the engine bundle, which must be built first.
- `aidi` (non-`case`) always starts the engine hardened (`apps/cli/src/engine-args.ts`): the permission gate, built into the engine (ADR 0010; the `--permission-gate` flag makes an engine without it refuse to start), the default loadout `read,grep,find,ls,xonsh,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel` unless `--tools` is given, and no context files, extensions, MCP, or startup network. `+name`/`-name` tool entries are resolved against that list, never the engine's default (which includes `bash`). The sandboxed xonsh shell is on by default and works only when the folder is a case; `--tools -xonsh` turns it off (ADR 0004).

## Build and Module Resolution

- All packages use `.ts` import specifiers (`allowImportingTsExtensions`, `rewriteRelativeImportExtensions`) with `erasableSyntaxOnly` and `verbatimModuleSyntax`: no enums, namespaces, or parameter properties, and type-only imports must use `import type`.
- The engine's own Aïdi features (`engine/aidi/packages/forensic-agent/src/extensions/aidi/`) import `@aidi/core` and `@aidi/tool-adapters`. The type check and vitest read their `src`; the built engine leaves them external and resolves the root workspace's `dist`, so rebuild core and tool-adapters, then the engine (`npm run build:engine`), before a session sees changes.
- `@aidi/cli` resolves `@aidi/core` through the workspace symlink to `packages/core/dist`. After changing core, rebuild it before running CLI tests (root `npm test` does this).
- `apps/cli/test/cli.e2e.test.ts` spawns the real `apps/cli/dist/cli.js` and is skipped with a warning when that file is missing. It cross-checks evidence hashes with the OS `shasum`, not Node crypto.
- Engine vitest configs alias every `@aidi/*` engine package to workspace source (`engine/aidi/vitest.base.ts`), so engine tests need no prior build.
- The `@aidi/` scope is shared by two separate workspaces: root packages (`core`, `tool-adapters`, `cli`) and engine packages (`forensic-agent`, `agent-core`, `ai`, `tui`, `codemode`, `mcp`, `schema`, `telemetry`). Root packages never import engine packages; the engine imports only `core` and `tool-adapters`.

## Architecture

### `aidi` Dispatch (`apps/cli/src/cli.ts`)

The CLI is a thin dispatcher. `aidi case <command>` runs in-process commands from `apps/cli/src/commands/`; `aidi vm <command>` (`commands/vm.ts`) talks to the VM helper. Everything else is `spawnSync`'d to the engine bundle with inherited stdio; the exit code is mirrored, and a signal death maps to 130.

Every mutating case command follows the same path:

1. `assertCaseDir`: `CaseHome.locate()` finds the folder's case under `~/.aidi/cases/` (ADR 0009); fails closed when there is none
2. `updateCase` (`packages/tool-adapters/src/case-workspace.ts`) takes the case's lock, restores `case.json` through store validation, mutates through the `CaseStore` API, and writes atomically
3. `appendCaseAudit` to `audit/audit.jsonl` (append-only by convention, explicitly **not** tamper-evident)

Two report paths exist. `apps/cli/src/commands/report.ts` renders the older Markdown case summary and must stay a pure function of case records (no live timestamps or environment data), so output is byte-identical across runs. The deterministic PDF report pipeline, whose numbers are checked against stored tool answers, lives in `packages/reporting/` (ADR 0018).

### Domain Core (`packages/core`)

- `CaseStore` / `InMemoryCaseStore` is the only way records enter a case. Never construct records directly. It enforces SHA-256 before evidence registration; no orphans (events cite evidence and a tool run, links cite entities and deriving events, findings cite events and tool runs); and finding states (only `claimed` may lack support, and only `setFindingState` moves a finding to `confirmed` or `disproved`).
- Tests get determinism through the `idFactory` and `now` store options.
- `snapshot.ts` holds the versioned `CaseSnapshot` format (`SNAPSHOT_SCHEMA_VERSION`). Changing it needs migration awareness.
- `correlation.ts` contains pure queries over store lists: `buildTimeline`, `correlateByHash`, `buildProcessTrees` (from `vm:process:spawn` events). Event `data_type` values are namespaced strings such as `fs:file:ingested` and `macos:quarantine:entry`.
- `policy.ts` evaluates intent policy as `allow | ask | deny`. Its shell-text guards are bypassable heuristics (ADR 0003). Never describe them as a hard floor or a security boundary.

### Permission Gate (`engine/aidi/packages/forensic-agent/src/extensions/aidi`)

It intercepts the engine's `tool_call` events, asks core for a decision, and renders prompts. Remembered approvals are exact-request and live in process memory only. The JSONL residue stores a SHA-256 request fingerprint and decision metadata, never raw commands or paths. Invalid policy falls back to prompting, cancellation denies, and audit-write failures are surfaced. ADR 0003 defines the three control planes: intent policy, adapter enforcement, and containment.

The gate also registers the `xonsh` tool (`src/xonsh-tool.ts`, ADR 0004), inactive until a tool list names it; the launcher's default loadout does. For it, the gate decides from the runner's parse (`evaluateShellAnalysis` in `packages/core/src/shell.ts`), not from text, and hands the approved run to the tool, which executes only that run. Execution lives in `packages/tool-adapters/src/xonsh.ts` and `runtime/xonsh_runner.py`: one fresh process per call under a `sandbox-exec` Seatbelt profile (no network, writes only to the case's `working/`). With `background: true` the run goes to `TaskSession` (`packages/tool-adapters/src/task-session.ts`, ADR 0012), which records it in `<case>/tasks/<id>/`; `task-notices.ts` in the engine's `aidi` folder tells the agent when it ends.

`case-folders.ts` beside the gate asks once whether the session's folder is a case, and registers files (`CaseEvidence`, hash, clone, verify) before `read`, `grep`, or `xonsh` opens them; the tool then gets the frozen copy in `<case>/files/`.

### VM Helper (`apps/vmd`)

`aidi-vmd` is Swift with zero dependencies (ADRs 0005 and 0006). The harness starts it as a child process per session and speaks JSON-RPC 2.0, one message per line, over stdio; the contract is `schemas/vmd-protocol/v1.json`, implemented by hand on both sides (`apps/vmd/Sources/aidi-vmd/Protocol.swift` and `packages/tool-adapters/src/vmd.ts`). Both reject unknown members, so a schema change must touch the schema, the helper, and the client in one commit. `scripts/build-vmd.zsh` embeds `git describe --always --dirty` through a generated, gitignored `BuildInfo.generated.swift` compiled under `-DAIDI_BUILDINFO`; a plain `swift build` falls back to `BuildInfo.swift` and an unsigned binary that reports `entitled: false`. Save and restore, macOS guests, and Rosetta are `#if arm64` in the SDK, so Intel builds must compile without them. Guests are `Guests.swift` (one queue owns them all); the harness side is `packages/tool-adapters/src/guest-session.ts`, and the agent tools and the `/vms` panel are `vm-tools.ts` and `vm-panel.ts` beside the permission gate. Golden images are baked by the harness from `images/*.json` (`golden-image.ts`, `qcow2.ts`), never by the helper. Tests that need the real binary skip when `apps/vmd/bin/aidi-vmd` is missing.

### Engine Fork (`engine/aidi`)

This is the Pi-derived runtime (upstream `b4eb35b`, ADR 0002). `packages/forensic-agent` holds the CLI, TUI integration, sessions, tools, and resources. The active built-in system prompt is `packages/forensic-agent/src/core/system-prompt.ts`; the root `system-prompts/forensic-core.md` is not loaded by any code yet. `--agent-dir` works by setting `AIDI_CODING_AGENT_DIR` at startup, so config paths must be read lazily, not cached at module scope (see `packages/forensic-agent/src/config.ts`). Biome governs engine formatting: tabs, line width 120.

### Scaffolding Not Yet Implemented

`toolsets/`, `profiles/`, `skills/`, and `prompts/` appear in `AGENTS.md`'s repository map but are not yet created, and the root `tests/` tree is empty. Root package tests live in each package's own `test/` directory.

## Conventions

- Commit messages use Conventional Commits with a package scope, for example `feat(core): ...`, `fix(engine): ...`, `test(cli): ...`, `docs(research): ...`.
- ADRs live in `docs/planning/decisions/NNNN-kebab-title.md` (0001 is superseded by 0002). Background research lives in `docs/research/`.
- `.aidi/` at the repository root is gitignored local runtime state from `aidi-dev.zsh`. Never commit it.
