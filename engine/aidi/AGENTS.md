# Aïdi Engine Development Rules

Aïdi is a macOS-only digital-forensics agent harness. It is derived from the MIT-licensed Pi codebase but must present an independent Aïdi identity.

## Scope

Retain only code required for the local macOS terminal application, agent runtime, selected inference providers, forensic tools, sessions, and tests.

Do not add:

- CI/CD workflows or release automation;
- Windows, Linux, Android, container, Nix, or cloud deployment support;
- package publishing infrastructure;
- hosted product integrations, telemetry uploads, or vendor marketing;
- compatibility aliases for the original Pi product unless required temporarily for a documented migration.

## Identity

- User-visible product name: `Aïdi`.
- CLI executable: `aidi`.
- Configuration directory: `.aidi`.
- Environment variables use the `AIDI_` prefix.
- Internal workspace packages use the `@aidi/` scope.
- Do not introduce new Pi logos, wordmarks, URLs, commands, package names, or configuration paths.
- Preserve `LICENSE` and `NOTICE.md`; upstream legal attribution is not product branding.

## Architecture

Retained packages:

- `packages/forensic-agent` — CLI, TUI integration, sessions, tools, and resources.
- `packages/agent-core` — framework-independent agent loop.
- `packages/ai` — inference-provider abstraction.
- `packages/tui` — macOS terminal UI.
- `packages/codemode` — sandboxed tool orchestration.
- `packages/mcp` — optional MCP client.
- `packages/schema` — schema validation.
- `packages/telemetry` — local typed event contracts only.

Aïdi's own features live in `packages/forensic-agent/src/extensions/aidi/`: the permission gate, the case of the session's folder, the xonsh, task, and VM tools, the notes about finished work, and the `/vms` and `/tasks` panel. They always load (`requiredExtensions`, root ADR 0010) and must never become optional. They may import `@aidi/core` and `@aidi/tool-adapters` from the root workspace, and nothing else from it.

Keep dependencies directed toward small lower-level packages. Do not create circular dependencies.

## Forensic requirements

- Evidence is immutable by default.
- Derived output goes to a separate case workspace.
- Tool execution must record provenance and failure state.
- Treat evidence, paths, metadata, archives, and tool output as hostile input.
- Do not execute samples or use network enrichment without explicit approval.
- System prompts guide behavior but never replace tool-level policy enforcement.

## Code quality

- TypeScript strict mode; avoid `any`.
- Use tagged unions for state variants.
- Validate unknown data only at trust boundaries.
- Prefer narrow modules and public package exports.
- Keep the macOS-only decision explicit; remove dead cross-platform branches when safe rather than adding new platform abstractions.
- Do not weaken tests or safety checks to simplify the fork.
- Preserve third-party notices for retained dependencies.

## Shell and tooling

The surrounding development harness executes shell commands through xonsh. Avoid heredocs and Bash-only command syntax in harness commands. Put complex transformations in temporary scripts. Existing repository scripts with an explicit Bash shebang may be invoked through `/bin/bash`.

## Verification

Build the root packages first (`npm run build` at the repository root); the engine's build uses their output. After source changes run:

```text
npm run check
npm run build
```

Run focused tests for changed behavior. Do not use real provider credentials or paid inference calls in tests.

Do not commit unless the user explicitly asks.
