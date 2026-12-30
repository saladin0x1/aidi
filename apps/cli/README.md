# Aïdi CLI

The `aidi` composition root: one command, like pi. Case commands manage the forensic case workspace of the current folder, `vm` commands talk to the `aidi-vmd` helper, and everything else passes through to the agent harness in `engine/aidi/`.

## Usage

```text
aidi                                  # interactive agent session (engine)
aidi --help, aidi -r, …               # agent harness, always started hardened (below)
aidi case init [dir] [--name <name>]  # make a folder a case without the question, for scripts
aidi case ingest <file>...            # hash, freeze, and register files, for scripts
aidi case list / status               # inspect the case
aidi case finding add --claim …       # record a claim (cited events make it recorded)
aidi case finding review <id> --state confirmed|disproved   # the human gate
aidi case report                      # deterministic markdown report
aidi vm capabilities [--json]         # what this Mac and the aidi-vmd build can do
aidi vm image list                    # golden images baked on this Mac
aidi vm image bake <recipe>           # bake one (--from <path> or --allow-network)
aidi vm boot-check <recipe>           # boot a real guest and destroy it (--count 1 to 20)
```

`aidi vm capabilities` starts the helper at `apps/vmd/bin/aidi-vmd` (build it with `npm run build:vmd`), asks for its capability report, and stops it. It starts no virtual machine. No `vm` command touches a case. Because `case` and `vm` are reserved, a prompt that starts with either word must be typed inside the session.

## Hardened harness

Aïdi does its forensic work by controlling disposable guests, so the agent on the Mac is a controller and gets no general-purpose host surface by default. Every agent session is started with:

| Flag | Why |
| --- | --- |
| `--permission-gate` | The gate is part of the engine and always on (ADR 0010). An engine build without it does not know this flag and exits. |
| `--tools read,grep,find,ls,xonsh,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel` | Read-only built-ins, the sandboxed xonsh shell and its background tasks, `score_file` for Linux programs (ADR 0013), the tools that save findings and write the report (ADR 0018), and the disposable-VM tools. Passing your own `--tools` list (or `--no-tools`) replaces this list; `+name` / `-name` entries adjust it (`--tools -xonsh`) rather than the engine's default, which includes `bash`. The gate still applies. |
| `--no-context-files` | The inherited engine would inject `AGENTS.md` / `CLAUDE.md` from the launch folder and every ancestor as trusted instructions, and that folder may be hostile evidence. |
| `--no-extensions`, `--no-mcp` | Only what the composition root names is loaded. Your own `-e <path>` still loads alongside the gate. |
| `--offline` | No catalog refresh, update check, package update, or helper-binary download at startup. Model calls are unaffected. |

The xonsh tool gives the agent a sandboxed shell and is on by default; `aidi --tools -xonsh` starts a session without it. It works only when the folder is a case and needs xonsh installed (or `AIDI_XONSH_PYTHON`). It asks before Python, redirects, `$(...)` and interpreters, and with no allow rules every command asks. It runs with no network and writes only to the case's `working/` folder (ADR 0004).

The sessionless subcommands `auth login`, `auth logout`, and `mcp` pass through unchanged. The gate is an intent-policy prompt, not a sandbox (ADR 0003).

Inside a session, `/vms` opens the VM panel. `Esc` or `q` closes it; `/vms close` hides one the agent opened. Closing the panel leaves VMs running: `x` stops the selected one, and ending the session destroys them all. `/tasks` opens the same panel on background tasks and VMs (ADR 0012). `/report` opens the newest report of the case (ADR 0018).

A folder is a case (ADR 0009). `aidi` asks once per folder; the case commands use the current folder unless `--case <dir>` is given, and fail closed when it has no confirmed case. Records live in `~/.aidi/cases/<name>-<id>/`, never in the folder. A folder with its own `case.json`, from an earlier version, still works.

## Case workspace layout

| Path | Purpose |
| --- | --- |
| `case.json` | Versioned snapshot of the case store (`@aidi/core` records) |
| `folder.json` | The folder the case belongs to: its path, volume, and inode |
| `evidence/`, `files/` | Frozen copies named by SHA-256, and the same copies under their original names |
| `derived/`, `audit/`, `indexes/`, `reports/`, `working/` | Standard case layout from `docs/architecture.md` |
| `runs/` | What each tool answered, `R1.txt`, `R2.txt`, and so on (ADR 0018) |
| `reports/<n>/` | A report as two PDFs, with its data and template |
| `tasks/<id>/` | Output and record of each background task; created when the first one starts |

Registering never modifies the source file: it is read for hashing, cloned or copied, and recorded as a tool run, an evidence item, and an `fs:file:ingested` event. The audit log is append-only JSONL; it is not tamper-evident.

## Build

The root npm workspace builds core, reporting, tool-adapters, then the CLI: `npm run build`. The launcher resolves the engine bundle relative to this package, so build the engine after it (`npm run build:engine`) before using non-case commands. After changing core or tool-adapters, rebuild both.
