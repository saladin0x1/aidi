# Tool Adapters

Safe wrappers for external forensic tools. An adapter owns capability detection, exact version capture, argument construction, execution limits, output parsing, and normalization into core records.

The engine imports this package (ADR 0010); it must never import the engine.

Adapters must not interpolate evidence-controlled values into shell command strings.

## aidi-vmd client (`src/vmd.ts`)

Starts the `aidi-vmd` helper as a child process and speaks protocol `aidi-vmd/1` (`schemas/vmd-protocol/v1.json`, ADR 0006):

- `startVmd(path)` spawns the helper with an empty environment, completes the `vmd.hello` handshake, and returns a client; `client.capabilities()` returns the validated capability report; `createGuest`, `operateGuest`, and `guests` control guests; `client.close()` ends the session, and the helper destroys its guests.
- Replies are validated against the schema by hand: unknown members, wrong types, unexpected ids, lines over 1 MiB, and non-JSON output are protocol errors.
- Every failure is a `VmdError` with a stage (`spawn`, `protocol`, `timeout`, `aborted`, `exited`, `remote`) and the tail of the helper's standard error. A protocol error, timeout, or abort stops the helper, because its state can no longer be trusted; a JSON-RPC error reply does not.

Tests drive a stand-in helper (`test/fake-vmd.mjs`) through hostile replies, and run against the real binary when `apps/vmd/bin/aidi-vmd` exists (`npm run build:vmd`), skipping with a reason otherwise.

## Golden images (`src/golden-image.ts`, `src/qcow2.ts`)

Bakes a recipe from `images/` into a read-only raw disk under `~/.aidi/images/<sha256>/`, with a provenance manifest (ADR 0006). `ensureGoldenImage()` accepts a source only if its size and SHA-256 match the recipe, downloads only when told the user allowed it, and leaves either a complete image or nothing. `listGoldenImages()` treats a damaged entry as an error. `ensurePreparedImage()` (`src/prepare-image.ts`) boots a stock image once through the helper and stores the result as a second image that starts faster.

## Guest session (`src/guest-session.ts`)

`GuestSession` is the one place a harness session starts, lists, watches, and destroys disposable guests. The engine's tools and panel and `aidi vm boot-check` all use it. `images()` reports what this Mac can boot, `findOrphans()` finds guests a killed helper left behind, and console text comes back without terminal sequences. `warm()` boots one guest ahead of time, which the next `start()` hands over, and `show()` opens a watch-only window (ADR 0014).

## Cases (`src/case-workspace.ts`, `src/case-evidence.ts`)

A folder's case lives under `~/.aidi/cases/` (ADR 0009). The engine and `aidi case` share this code.

- `CaseHome.locate(folder)` says what a folder is: `found`, `own` (the earlier layout), `moved`, `replaced`, `none`, or `refused`. It creates nothing. `create()` and `continueWith()` need the user's consent first.
- `updateCase()` is the only way records change: it holds the case's lock while it reads, changes, and writes them.
- `CaseEvidence.survey()` lists what reading a file or folder involves from metadata alone. `register()` hashes, clones with `clonefile(2)` (through `/bin/cp -c -P`), checks the clone, and records it. Failures, links, and skipped files are part of the result.

## xonsh (`src/xonsh.ts`, `runtime/xonsh_runner.py`)

Runs one xonsh command in a fresh process under a macOS Seatbelt profile (ADR 0004):

- `discoverXonsh()` finds xonsh's Python (`AIDI_XONSH_PYTHON`, or the `#!` line of `xonsh` on `PATH`). Aïdi never installs it.
- `prepareSandbox(caseDir, evidencePaths, start)` grants the case and each evidence file outside it by literal path; the command starts in `start`.
- `startXonshRun()` starts the runner, which parses the command once and reports its structure. `execute()` runs exactly that parse; `cancel()` discards it.

The sandbox denies network access, reads outside system roots, the xonsh environment, the case folder and the registered evidence, writes outside `working/`, and execution of anything in the case. It does not stop an approved interpreter from interpreting case files.

`execute()` accepts `onOutput` for callers that need every byte rather than the last 50 KiB. The runner holds a pipe to its parent (descriptor 4) and kills its process group when that pipe closes, so a run cannot outlive a killed harness.

Python packages in xonsh's environment work inside the sandbox too. The agent is told about two: pyelftools for Linux programs and pefile for Windows programs. They are optional, and Aïdi never installs them.

Integration tests use the real `sandbox-exec` and skip when xonsh is not installed. The tests of pyelftools and pefile also skip when the package is missing.

## File scores (`src/file-score.ts`, `runtime/score_elf.py`)

Scores a Linux program with a trained XGBoost model (ADR 0013). How it was trained is in `docs/research/elf-malware-classifier.md`.

- `scoreFile()` reads the file in a sandbox of its own: no writing, no network, no other program, no view of the case. The file arrives as an open descriptor. It needs the Python that xonsh is installed in, and no package.
- The result is `scored`, `unsupported` (the model cannot judge this file), or `failed`, `timed-out`, `aborted`. A model that does not match its `card.json` is refused.
- `recordFileScore()` stores a tool run and an `ml:score:elf` event on the evidence item, never a finding.

## Background tasks (`src/task-session.ts`)

`TaskSession` runs approved xonsh runs in the background (ADR 0012). It works without a model or a terminal.

- `start()` returns a task id at once and refuses a fifth running task. `stop()` and `close()` end tasks and wait for them. A task whose process does not end is reported as `stopping`, never as gone.
- `<case>/tasks/<id>/output.log` keeps the first 64 MiB and the last 64 KiB. `task.json` (`schemaVersion` 1) holds the command, times, state, exit code, and the SHA-256 of the output file.
- `onEnded` reports each end once. A failing listener can neither undo a start nor hide an end.
- If the harness is killed, `task.json` keeps saying `running` with `endedAt: null`. Readers must treat that as "end not recorded".

## Saved answers, findings, and reports (`src/case-runs.ts`, `src/case-reports.ts`, `src/typst.ts`)

What ADR 0018 records. What a finding or a report may claim is decided in `packages/reporting`.

- `saveRunOutput()` saves what a tool answered as `<case>/runs/R<n>.txt`, read-only, with its SHA-256 in the case records. `readRunOutputs()` refuses an answer that is missing or has changed.
- `addCitedFinding()` records a conclusion with the file and the answers it rests on. It is `recorded`; only a person can confirm it.
- `saveReport()` makes the next numbered folder in `reports/`. A report that fails leaves nothing behind.
- `drawPdf()` runs Typst in a sandbox: no network, no other program, nothing to read but the report and its fonts. `discoverTypst()` finds it; Aïdi never installs it.
