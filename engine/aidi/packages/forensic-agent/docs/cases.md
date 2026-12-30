# Cases

A folder is a case. Change into the folder that holds what you want to examine and run `aidi`; there is nothing to set up.

## The first start

The first time, Aïdi asks whether to use the folder as a case. The question shows the folder, where the records will be kept, and which model provider will receive what the agent reads.

- **Yes** creates the case. Aïdi does not ask again in this folder.
- **No** starts a session in which `read`, `grep`, and `xonsh` cannot open the folder's files. `ls` and `find` can still list names.

Aïdi refuses the home folder, system folders, and its own folder: start in a subfolder. Without a terminal user (`--print`, `--mode json`) the answer is no; run `aidi case init` in the folder first.

If you move or rename the folder, or replace it with another one, Aïdi asks whether it is still the same case.

## Evidence

Aïdi never writes in your folder. Before a tool reads a file there, Aïdi:

1. hashes the original (SHA-256, MD5, SHA-1);
2. keeps a read-only copy in the case and checks that its hash matches;
3. records the file, its times, and any quarantine mark, and adds a line to the audit log.

The tool then reads the copy. On the same disk the copy takes no extra space.

- `read` registers the one file, `grep` the folder it searches, and `xonsh` the whole folder, because Aïdi cannot know which files a command will open. The status line shows the progress.
- Above 200 new files or 2 GiB, Aïdi asks first.
- A file that changed is registered again as new evidence. The earlier copy stays. A deleted file can still be read from the case.
- Links are listed but never followed.
- A file larger than 1 GiB on another disk is not copied. Aïdi hashes it again before each use and refuses it if it changed. `grep` and `xonsh` reach it only when the call names it.

What was skipped or could not be read is said in the tool's result.

**Not covered:** files you pass as `aidi @file`, the output of `!command`, and files outside the case folder reach the conversation without being registered.

## Records

Each case has a folder `~/.aidi/cases/<name>-<id>/`:

| Path | Holds |
|---|---|
| `case.json` | Evidence, tool runs, events, and findings |
| `folder.json` | Which folder the case belongs to |
| `evidence/` | The frozen copies, named by SHA-256 |
| `files/` | The same copies under their original names |
| `working/` | The only place `xonsh` can write |
| `runs/` | What each tool answered, `R1.txt`, `R2.txt`, and so on |
| `reports/` | [Reports](reports.md), numbered |
| `tasks/` | Output of [background tasks](background-tasks.md) |
| `audit/`, `reports/` | The audit log and generated reports |

The audit log is append-only by convention, not tamper-evident. The case does not move with the folder when you copy it to another Mac.

## Commands

Run these in the folder: `aidi case status`, `list`, `report`, `finding add`, and `finding review`. `aidi case init` and `ingest` exist for scripts.

A folder that holds its own `case.json`, from an earlier version, still works as it did. ADR 0009 records the design.
