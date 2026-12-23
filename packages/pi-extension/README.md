# @aidi/pi-extension

Aïdi's engine-integration layer.

This package translates pure domain policy from `@aidi/core` into runtime
behavior in the Pi-derived engine: permission prompts, tool-call interception,
lifecycle hooks, bounded rendering, and forensic audit integration.

The current permission gate is a prototype intent-policy UI. Its remembered
approval is exact-request and process-local; it does not persist command text.
The JSONL residue stores a SHA-256 request fingerprint and decision metadata,
not raw commands, paths, or refusal explanations. The fingerprint supports
correlation; it is not an encryption or confidentiality mechanism.

It is **not** a sandbox or the authoritative evidence-safety boundary. Typed
forensic adapters and the execution environment must independently enforce
canonical paths, immutable evidence, argument arrays, network egress, and
sample-execution containment. Invalid policy fails back to conservative
prompting, cancellation denies, and audit-write failures are surfaced to the
user.

## Disposable-guest tools

The gate registers `vm_start`, `vm_log`, and `vm_stop` (ADR 0006, decision
15), inactive until a tool list names them; the launcher's default loadout
does. Starting and destroying a guest asks; reading its console is allowed by
default. Rules match a recipe name for `vm_start` and a guest name for the
others. Console output is stripped of terminal sequences and returned as
marked, untrusted text. Guests are destroyed when the session ends. These
calls reach the permission audit but are not yet case tool runs.

## xonsh tool

The gate also registers a `xonsh` tool (ADR 0004). It is registered inactive
and is on only when the tool list names it, which the `aidi` launcher's
default loadout does (`aidi --tools -xonsh` leaves it out). Each call is
parsed by the runner before anything runs and decided from that structure:
plain literal commands can match allow rules; Python, `$(...)`, redirects,
dynamic arguments, and interpreters always ask; unparseable commands are
refused. The tool then executes only the exact run the gate approved, inside
the Seatbelt sandbox from `@aidi/tool-adapters`. Runs are not yet recorded as
case tool runs.
