# Tool Adapters

Safe wrappers for external forensic tools. An adapter owns capability detection, exact version capture, argument construction, execution limits, output parsing, and normalization into core records.

Adapters must not interpolate evidence-controlled values into shell command strings.

## aidi-vmd client (`src/vmd.ts`)

Starts the `aidi-vmd` helper as a child process and speaks protocol `aidi-vmd/1` (`schemas/vmd-protocol/v1.json`, ADR 0006):

- `startVmd(path)` spawns the helper with an empty environment, completes the `vmd.hello` handshake, and returns a client; `client.capabilities()` returns the validated capability report; `client.close()` ends the session.
- Replies are validated against the schema by hand: unknown members, wrong types, unexpected ids, lines over 1 MiB, and non-JSON output are protocol errors.
- Every failure is a `VmdError` with a stage (`spawn`, `protocol`, `timeout`, `aborted`, `exited`, `remote`) and the tail of the helper's standard error. A protocol error, timeout, or abort stops the helper, because its state can no longer be trusted; a JSON-RPC error reply does not.

Tests drive a stand-in helper (`test/fake-vmd.mjs`) through hostile replies, and run against the real binary when `apps/vmd/bin/aidi-vmd` exists (`npm run build:vmd`), skipping with a reason otherwise.

## xonsh (`src/xonsh.ts`, `runtime/xonsh_runner.py`)

Runs one xonsh command in a fresh process under a macOS Seatbelt profile (ADR 0004):

- `discoverXonsh()` finds xonsh's Python (`AIDI_XONSH_PYTHON`, or the `#!` line of `xonsh` on `PATH`). Aïdi never installs it.
- `prepareSandbox(caseDir, evidencePaths)` requires a case folder and grants each registered evidence file by literal path.
- `startXonshRun()` starts the runner, which parses the command once and reports its structure. `execute()` runs exactly that parse; `cancel()` discards it.

The sandbox denies network access, reads outside system roots, the xonsh environment, the case folder and the registered evidence, writes outside `working/`, and execution of anything in the case. It does not stop an approved interpreter from interpreting case files.

Integration tests use the real `sandbox-exec` and skip when xonsh is not installed.
