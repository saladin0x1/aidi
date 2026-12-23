# ADR 0003: Separate permission intent from authoritative containment

- Status: Accepted
- Date: 2026-12-10
- Updated by: ADR 0010 (the engine itself renders questions; `packages/pi-extension` is gone)
- Updated by: ADR 0005 (guests run under Virtualization.framework first and QEMU second, not QEMU only)

## Context

Aïdi lets an agent propose reads, writes, external-tool runs, network access, and
contained sample execution. A terminal approval menu can capture user intent,
but it cannot by itself make an unsafe action safe. The inherited engine runs
extensions with host-process authority, shell command text is difficult to
classify soundly, and evidence-controlled paths and arguments are untrusted.

Comparative review of Claude Code, OpenCode, Codex CLI, Gemini CLI, and Goose
also shows that permission policy and isolation are distinct mechanisms. Some
products offer configurable approvals without a sandbox; others combine
approval policy with OS containment, but their coverage and defaults vary.

Aïdi's early prototype called a few lexical shell denials a “hard floor.” That
claim exceeded the mechanism: aliases, alternate executables, scripts,
interpreters, encoded commands, and tool-mediated side effects can bypass text
matching.

## Decision

Aïdi separates three control planes:

1. **Intent policy** — `packages/core` evaluates typed requests as
   `allow`, `ask`, or `deny`. `packages/pi-extension` renders questions and
   blocks engine calls according to that decision.
2. **Capability enforcement** — narrow adapters resolve canonical paths,
   enforce evidence immutability and workspace boundaries, construct argument
   arrays, apply limits, and gate network destinations. These checks are
   authoritative even after user approval.
3. **Containment** — dynamic execution and other high-risk activity run only
   in an approved disposable QEMU guest or another explicitly documented
   isolation boundary. The Pi-derived engine is not treated as a sandbox.

The following invariants apply:

- A stronger denial is monotonic. Remembered approvals, hooks, model
  classifiers, stale processes, or later inspection cannot revive it.
- Invalid or missing policy never auto-approves a mutating or unknown action.
  Non-interactive operation fails closed when a required human decision cannot
  be obtained.
- Model output may advise but cannot authorize an action or satisfy a
  human-only checkpoint.
- Remembered approvals use the narrowest practical scope. The prototype keeps
  exact-request approvals in process memory only; it does not persist raw
  command text, paths, secrets, or refusal explanations.
- Material decisions record actor, decision, source, scope, timestamp, and a
  opaque request fingerprint for correlation. Full normalized arguments belong only in
  the case tool-run ledger where sensitive fields can be structurally
  redacted.
- Command-text guards remain defense-in-depth heuristics and are labelled as
  such. They are not evidence-safety or containment boundaries.
- Policy evaluation, adapter authorization, and containment selection are
  tested independently.

## Consequences

- Broad shell access cannot be the normal forensic-tool interface. New
  capabilities should be expressed as typed adapters with explicit risk and
  egress metadata.
- A successful permission prompt does not bypass adapter checks or authorize
  direct sample execution on macOS.
- Durable approval storage, if later added, requires versioned schemas,
  atomic replacement, concurrent-update tests, explicit revocation semantics,
  and a design review before implementation.
- Audit-write failures must be visible. Whether a particular high-risk action
  must also be blocked when its audit record cannot be committed is decided by
  case policy and enforced at the adapter boundary.
- The UI may be less convenient than broad “always allow” systems, especially
  for explicit human checkpoints. This is intentional for a forensic lab.

## Alternatives considered

### Treat the permission menu as the security boundary

Rejected. In-process extensions and shell tools retain host authority, and a
confirmation dialog does not validate canonical paths, arguments, egress, or
execution containment.

### Use a model classifier to auto-approve low-risk actions

Rejected as an authority mechanism. A classifier may provide a risk signal,
but model output is not a permission grant and cannot overrule policy or a
human-only checkpoint.

### Persist full commands for convenient reusable approvals

Rejected for the prototype. Commands routinely contain credentials, case
paths, query text, and other sensitive values. Exact request identity is kept
in memory and audit residue stores only a fingerprint and bounded metadata.

### Rely on QEMU alone

Rejected. Guest isolation is necessary for dynamic sample execution but does
not replace host-side path, evidence, audit, and egress enforcement for static
analysis and case management.

## Security and forensic impact

This decision narrows Aïdi's claims to what its mechanisms can support. It
preserves evidence immutability as an adapter and storage invariant, keeps
sample execution outside the host engine, prevents model self-authorization,
and makes permission provenance auditable without unnecessarily retaining
secret-bearing command text.
