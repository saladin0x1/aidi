# Aïdi CLI

The `aidi` composition root: one command, like pi. Everything that is not `case` passes through to the agent harness in `engine/aidi/`; case commands manage the forensic case workspace of the current folder.

## Usage

```text
aidi                                  # interactive agent session (engine)
aidi --help, aidi -r, …               # agent harness (project context files disabled)
aidi case init [dir] --name <name>    # make a folder a case (dir defaults to .)
aidi case ingest <file>...            # hash and register evidence (SHA-256 first)
aidi case list / status               # inspect the case
aidi case finding add --claim …       # record a claim (cited events make it recorded)
aidi case finding review <id> --state confirmed|disproved   # the human gate
aidi case report                      # deterministic markdown report
```

Agent launches always receive `--no-context-files`. The inherited engine would otherwise inject `AGENTS.md` / `CLAUDE.md` from the launch folder and every ancestor into the system prompt as trusted instructions, and in a forensic lab that folder may be hostile evidence. The sessionless subcommands `auth login`, `auth logout`, and `mcp` pass through unchanged.

Folder scoping mirrors pi sessions: every case command uses the current directory unless `--case <dir>` is given, and fails closed when the folder has no `case.json`.

## Case workspace layout

| Path | Purpose |
| --- | --- |
| `case.json` | Versioned snapshot of the case store (`@aidi/core` records) |
| `evidence/`, `derived/`, `audit/`, `indexes/`, `reports/`, `working/` | Standard case layout from `docs/architecture.md` |

Ingest never modifies the source file: it streams it once for hashing and records the tool run, evidence item, and `fs:file:ingested` event. The audit log is append-only JSONL; it is not tamper-evident.

## Build

The root npm workspace builds core then CLI: `npm run build`. The launcher resolves the engine bundle relative to this package, so build `engine/aidi` too (`npm run build` there) before using non-case commands.
