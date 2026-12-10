# Aïdi CLI

The `aidi` composition root: one command, like pi. Case commands manage the forensic case workspace of the current folder, `vm` commands talk to the `aidi-vmd` helper, and everything else passes through to the agent harness in `engine/aidi/`.

## Usage

```text
aidi                                  # interactive agent session (engine)
aidi --help, aidi -r, …               # agent harness, always started hardened (below)
aidi case init [dir] --name <name>    # make a folder a case (dir defaults to .)
aidi case ingest <file>...            # hash and register evidence (SHA-256 first)
aidi case list / status               # inspect the case
aidi case finding add --claim …       # record a claim (cited events make it recorded)
aidi case finding review <id> --state confirmed|disproved   # the human gate
aidi case report                      # deterministic markdown report
aidi vm capabilities [--json]         # what this Mac and the aidi-vmd build can do
```

`aidi vm capabilities` starts the helper at `apps/vmd/bin/aidi-vmd` (build it with `npm run build:vmd`), asks for its capability report, and stops it. It starts no virtual machine and touches no case. Because `case` and `vm` are reserved, a prompt that starts with either word must be typed inside the session.

## Hardened harness

Aïdi does its forensic work by controlling disposable guests, so the agent on the Mac is a controller and gets no general-purpose host surface by default. Until guest-control tools exist, every agent session is started with:

| Flag | Why |
| --- | --- |
| `--extension <repo>/packages/pi-extension/src/permission-gate.ts` | The permission gate always loads. If it is missing, `aidi` refuses to start; if it fails to load, the engine exits. |
| `--tools read,grep,find,ls,xonsh` | Read-only built-ins plus the sandboxed xonsh shell. Passing your own `--tools` list (or `--no-tools`) replaces this list; `+name` / `-name` entries adjust it (`--tools -xonsh`) rather than the engine's default, which includes `bash`. The gate still applies. |
| `--no-context-files` | The inherited engine would inject `AGENTS.md` / `CLAUDE.md` from the launch folder and every ancestor as trusted instructions, and that folder may be hostile evidence. |
| `--no-extensions`, `--no-mcp` | Only what the composition root names is loaded. Your own `-e <path>` still loads alongside the gate. |
| `--offline` | No catalog refresh, update check, package update, or helper-binary download at startup. Model calls are unaffected. |

The xonsh tool gives the agent a sandboxed shell and is on by default; `aidi --tools -xonsh` starts a session without it. It works only inside a case folder and needs xonsh installed (or `AIDI_XONSH_PYTHON`). It asks before Python, redirects, `$(...)` and interpreters, and with no allow rules every command asks. It runs with no network and writes only to the case's `working/` folder (ADR 0004).

The sessionless subcommands `auth login`, `auth logout`, and `mcp` pass through unchanged. The gate is an intent-policy prompt, not a sandbox (ADR 0003).

Folder scoping mirrors pi sessions: every case command uses the current directory unless `--case <dir>` is given, and fails closed when the folder has no `case.json`.

## Case workspace layout

| Path | Purpose |
| --- | --- |
| `case.json` | Versioned snapshot of the case store (`@aidi/core` records) |
| `evidence/`, `derived/`, `audit/`, `indexes/`, `reports/`, `working/` | Standard case layout from `docs/architecture.md` |

Ingest never modifies the source file: it streams it once for hashing and records the tool run, evidence item, and `fs:file:ingested` event. The audit log is append-only JSONL; it is not tamper-evident.

## Build

The root npm workspace builds core, tool-adapters, pi-extension (type check only), then the CLI: `npm run build`. The launcher resolves the engine bundle relative to this package, so build `engine/aidi` too (`npm run build` there) before using non-case commands.
