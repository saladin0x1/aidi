# ADR 0009: The folder is the case

- Status: Accepted
- Date: 2026-12-12
- Amended: 2026-12-29 (decisions 1, 3, 5, and 7, from building it: where the
  question is asked, the frozen tree, and what the shell can read)

## Context

Today a case is a folder that holds `case.json` and the workspace
directories (`evidence/`, `derived/`, `audit/`, `indexes/`, `reports/`,
`working/`), created by `aidi case init`; evidence enters only through
`aidi case ingest`, which hashes a file and records its path. That respects
the forensic invariants but asks the analyst for ceremony before the first
question. People use coding agents by changing into a folder and starting the
agent; they will use Aïdi the same way or not at all.

Two invariants constrain any change: original evidence is never modified, and
analysis writes never land beside the source evidence (`AGENTS.md`,
invariants 1 to 3). The folder an analyst starts in is often the evidence
itself: a download folder, a copied triage collection, a mounted image.
`ingest` today records a path without keeping the bytes, so a file changed or
deleted after registration leaves a case that cannot be re-checked.

The user chose the three options below on 2026-12-12.

## Decision

1. **The folder is the case.** Running `aidi` in a folder works on that
   folder as one case, the way sessions already belong to folders.
   `aidi case init`, `ingest`, and `report` remain for scripting; nothing
   requires them. `init` creates the same case as the question in decision 3,
   which is how a session without a terminal user gets one.
2. **Case records live outside the folder.** Each case has its own directory
   under Aïdi's home, `~/.aidi/cases/<folder-name>-<id>/`, holding
   `case.json`, `folder.json`, and the workspace directories. `<id>` is
   derived from the folder's canonical path. `folder.json` records that path,
   the folder's device and inode numbers, and when it was first seen. Aïdi
   never writes into the case folder. If the folder's path changes, Aïdi
   matches it by device and inode when it can and asks before treating it as
   the same case; it never merges cases silently.
3. **Ask once per folder.** The first `aidi` in a folder that is not a case
   asks one question that sets scope and discloses data flow: this folder
   becomes a case; Aïdi reads files here and never writes to them; its
   records go to the case directory shown; files the agent reads may be sent
   to the configured model provider, named. Accepting creates the case.
   Declining starts a session in which no tool reads this folder's files. The
   engine asks, not the launcher, because only the engine knows the provider,
   and because `/resume` can move a session to another folder. Without a user
   to ask (`--print`, `--mode json`) the answer is no. Aïdi
   refuses to make a case of the home folder, `/`, `/Users`, system
   folders, or any folder inside `~/.aidi`, and suggests a subfolder.
4. **Register on first use.** Listing names and sizes registers nothing.
   Before any tool reads a file's contents or hands it to a guest, the
   harness registers it: SHA-256 of the original, path, size, its timestamps
   and extended attributes (including any quarantine record) as read from the
   original, an audit line, and a tool run. Hash before analysis still holds;
   the analyst no longer types it. A single tool call that would register
   more than a set number of files or bytes asks first. Symbolic links are
   recorded as links and never followed.
5. **Keep a frozen copy.** Registration clones the file into the case's
   `evidence/` directory, named by its SHA-256, with `clonefile(2)` and
   `CLONE_NOFOLLOW`. On the same APFS volume this is instant and shares
   storage; if the original later changes, the case still holds the bytes
   that were analysed. The clone is re-hashed, must match, and is made
   read-only. A file on another volume is copied in when it is below a size
   limit; above it, the case keeps a reference and re-hashes the original
   before every use, failing closed on a mismatch. Analysis always reads the
   frozen copy, never the original. The clone's own timestamps and inode are
   new; the record keeps the original's. The case also holds `files/`, a tree
   of the registered files under their original names, made of hard links to
   the frozen copies. Tools that read contents work on this tree, so their
   output shows the names the analyst knows. A file that changed since it was
   registered is registered again as new evidence, and the earlier copy stays.
6. **Existing case folders keep working.** A folder that holds `case.json`
   from the earlier layout is opened as before.
7. **The xonsh shell follows.** Its only writable location becomes the
   case's `working/` directory under `~/.aidi/cases/`. It starts in `files/`
   and cannot read the original folder: which files a command will read cannot
   be known before it runs, so the whole folder is registered before the first
   command, after a question when it is large. A file kept by reference is
   readable only by a command that names it.

## Consequences

- Starting is `cd` and `aidi`; the first question is the only ceremony.
- The case does not travel when the folder is copied elsewhere; exporting a
  case becomes an explicit command later.
- Case storage grows with frozen copies from other volumes; the size limit
  and the reference fallback bound it.
- The launcher gains a folder-to-case lookup, the permission gate gains
  automatic registration, and `docs/architecture.md`, the README, and the CLI
  help change with the implementation.
- Registration happens inside tool calls, so its cost (hashing a large file)
  appears in a session; it must report progress and respect cancellation.

## Alternatives considered

### Case records in a hidden `.aidi/` inside the folder

Rejected by the user. The case would travel with the folder, but it writes
beside the evidence, breaking invariant 2, and fails on read-only folders and
mounted images.

### Creating a case silently on first use

Rejected by the user. It saves one keypress but loses the explicit scope and
the disclosure that file contents may reach the model provider.

### Reference only, no frozen copy

Rejected by the user. No storage cost, but a case breaks when the original is
edited or deleted, and the bytes analysed cannot be produced later.

## Security and forensic impact

Original evidence is read, hashed, and cloned, never written; Aïdi writes
only under its own home. Every analysis reads a hash-verified frozen copy, so
a later change to the original cannot alter what a finding cites. The first
prompt makes the model provider an explicit part of the case's scope.
Refusing home and system folders keeps a mistaken start from turning a whole
disk into a case. Registration is recorded as a tool run with its audit line,
so the evidence trail is unchanged from explicit ingestion.

## Amendment, 2026-12-30: the built-in tools stay in the current folder

`read`, `grep`, `find`, and `ls` run in Aïdi's own process with all of the
user's rights. The gate used to allow them everywhere, so the agent could read an
SSH key or Aïdi's API keys without a question. They now see the folder Aïdi was
started in and nothing else. A path outside it, also through a link, is refused.
No answer and no rule widens it, and Aïdi started in the home folder or above it
gets none of them.

Two things follow. The agent cannot open Aïdi's documentation and names the
document instead. It reads results in the case's `working/` folder with `xonsh`,
which is sandboxed.
