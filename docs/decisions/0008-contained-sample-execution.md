# ADR 0008: Contained sample execution

- Status: Proposed
- Date: 2026-12-10

## Context

`AGENTS.md` forbids executing samples during ordinary analysis and requires
an ADR before enabling sample execution. Detonation is central to Aïdi's
purpose, so the conditions under which it happens must be explicit.

ADRs 0005 to 0007 propose the engines, the helper, and network isolation.
Research found that an agent inside a detonated guest can be killed or
impersonated, that guests are fingerprintable, and that evidence gathered
outside the guest is more trustworthy than anything the guest reports.

## Decision

1. **Where.** Samples execute only inside disposable guests created under
   ADRs 0005 and 0006. Never on the host, never through the xonsh tool
   (ADR 0004), and never in analysis or appliance VMs.
2. **Approval each time.** Every detonation needs explicit user approval with
   a risk description: the sample's SHA-256, guest image and OS, network mode,
   duration, and what will be captured. Model output cannot authorize a
   detonation. Air-gapped is the default unless the user chooses otherwise.
3. **Delivery.** The sample is registered as evidence first (hash before
   analysis) and delivered read-only, as an attached disk or a hashed vsock
   stream. The delivery is recorded as a tool run.
4. **Order of collection:**
   1. a baseline from the clean guest, before delivery;
   2. during the run: host packet capture, serial log, and agent heartbeats;
   3. after stopping the guest: a disk diff in a separate analysis VM with
      the disk attached read-only, and memory by the supported route
      (ADR 0005);
   4. agent output collected after detonation, recorded as a guest-reported
      signal.
5. **Limits and teardown.** Each run has a time limit. The guest is destroyed
   afterwards and its overlay is deleted, unless the user keeps it as a
   hashed derived artifact.
6. **Nothing from a guest runs on the host.** Derived artifacts are hashed and
   provenance-linked, and parsed only in analysis VMs or by read-only parsers
   with limits.
7. **Reports state the conditions:** engine and version, guest image hash,
   network mode, captures taken and missing, truncations, guest
   detectability, and that absence of observed behaviour is not proof of
   absence.

## Consequences

- Every detonation needs a human decision; there is no unattended batch mode
  until a separate decision defines one.
- Evasive samples may stay quiet in fingerprintable guests, and reports must
  say so.
- Retained overlays contain live malware and must be stored and labelled
  like evidence.

## Alternatives considered

### Execution on the host under Seatbelt

Rejected. A sandbox profile is not a detonation environment, and the host is
never the subject of analysis.

### Upload to online sandboxes

Out of scope here. It sends samples off the machine and needs its own
approval and disclosure under `AGENTS.md`.

### Static analysis only

Rejected as the only mode. It is kept as the default for evidence that does
not need execution.

## Security and forensic impact

Execution is confined to single-use guests behind isolation the host
controls, gated by a human decision with a stated risk. Collection favours
evidence the sample cannot tamper with, and reports carry the conditions
needed to judge every conclusion.
