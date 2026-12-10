# Tool Adapters

Safe wrappers for external forensic tools. An adapter owns capability detection, exact version capture, argument construction, execution limits, output parsing, and normalization into core records.

Adapters must not interpolate evidence-controlled values into shell command strings.

## xonsh (`src/xonsh.ts`, `runtime/xonsh_runner.py`)

Runs one xonsh command in a fresh process under a macOS Seatbelt profile (ADR 0004):

- `discoverXonsh()` finds xonsh's Python (`AIDI_XONSH_PYTHON`, or the `#!` line of `xonsh` on `PATH`). Aïdi never installs it.
- `prepareSandbox(caseDir, evidencePaths)` requires a case folder and grants each registered evidence file by literal path.
- `startXonshRun()` starts the runner, which parses the command once and reports its structure. `execute()` runs exactly that parse; `cancel()` discards it.

The sandbox denies network access, reads outside system roots, the xonsh environment, the case folder and the registered evidence, writes outside `working/`, and execution of anything in the case. It does not stop an approved interpreter from interpreting case files.

Integration tests use the real `sandbox-exec` and skip when xonsh is not installed.
