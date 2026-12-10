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
