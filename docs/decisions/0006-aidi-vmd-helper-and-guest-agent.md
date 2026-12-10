# ADR 0006: The `aidi-vmd` helper, the guest agent, and the VM panel

- Status: Accepted
- Date: 2026-12-10

## Context

VZ is usable only from Swift or Objective-C and only by a binary that carries
the `com.apple.security.virtualization` entitlement (ADR 0005). Aïdi's harness
is Node.js. Giving the whole harness that entitlement, or loading VZ into it
through a native addon, would widen the most exposed process. `AGENTS.md`
requires an ADR before introducing a privileged helper.

The agent must control guests through narrow tools, never a host shell. Every
guest is hostile: anything it returns may be forged, oversized, or crafted to
attack a parser. Research (`docs/research/macos-vm-isolation.md`) found:

- vsock is the established control channel (Lima, Tart, vfkit). The host is
  CID 2 and must use the framework; guest agents have been hijacked from
  inside guests (CVE-2026-53657).
- Shared folders (virtio-fs) have produced guest-to-host escapes in other
  products in 2026 (CVE-2026-77179, CVE-2026-47243).
- Velociraptor's artifact model (YAML, parameters, preconditions, collectors,
  result tables) is a good fit, but its client/server transport needs TCP,
  and its own security model treats client data "as signals, not facts".
- Many clones restored from one memory snapshot share RNG state,
  identifiers, MAC addresses, and a stale clock unless reseeded.
- The engine's extension API already supports live widgets, non-capturing
  overlays, footer status, shortcuts, and commands.

## Decision

1. **One helper, built on each Mac.** `aidi-vmd` is a small Swift program and
   the only Aïdi component that uses VZ or launches QEMU. It is compiled with
   the Command Line Tools and ad-hoc signed locally with
   `com.apple.security.virtualization` only. It never requests
   `com.apple.vm.networking`. It is not distributed as a prebuilt download;
   doing so would require Developer ID signing and notarization.
2. **A typed, versioned interface over the helper's own pipes.** The harness
   starts `aidi-vmd` as a child process for each session and speaks JSON-RPC
   2.0 over its standard input and output, one message per line, with a size
   limit per line. No socket file exists, so no other local process can drive
   the helper. Requests carry ids; notifications carry events (lifecycle,
   heartbeats, capture counters) for the panel. Methods are versioned:
   capabilities, create, start, stop, destroy, exec, collect, capture, status.
   Unknown or malformed requests are refused. Bulk data never travels in
   messages: the helper writes files into the case workspace while hashing
   them and replies with path, SHA-256, size, and truncation. The harness and
   its permission gate decide; the helper enforces structural limits
   regardless of what it is asked. A long-running daemon on a Unix socket
   (mode 0600 with a peer check) is a later option, for a warm pool that
   outlives a session.
3. **A wiring allowlist.** A guest may receive only: a per-run boot disk
   overlay, read-only evidence or sample disks, one vsock device, a one-way
   serial log, and the network of ADR 0007. Never: shared directories, the
   Rosetta share, clipboard or display-agent channels, USB, audio, or port
   forwards.
4. **A minimal guest agent.** The host dials the agent's vsock port; the
   agent never initiates control. Commands: hello, run-collector,
   stream-file, heartbeat. Every reply is framed, size-capped, and timed out.
   Agent output is recorded as an observation tagged pre- or post-detonation;
   post-detonation output is a signal only (ADR 0008).
5. **Artifacts after Velociraptor.** Collections are defined as versioned YAML
   artifacts with parameters, preconditions, per-OS collectors, and result
   columns. Aïdi does not adopt Velociraptor's client, server, or transport.
   An unmodified Velociraptor offline collector may run inside Linux guests;
   its output ZIP is hostile data and its hashes are recomputed on the host.
6. **Files out by stream only.** Files leave a guest as vsock streams with
   size caps and timeouts, written into the case workspace while SHA-256 is
   computed on the host. Truncation and errors are recorded.
7. **Fresh machines.** Golden images are read-only and hashed once. Each run
   gets its own overlay (APFS clone, qcow2 overlay, or DiskImageKit layer)
   and every guest is used once. The warm pool defaults to clone-and-boot.
   Restoring a saved state (VZ on Apple silicon, QEMU file migration on HVF)
   becomes a fast path only after tests confirm concurrent restores, vsock
   after restore, and reseeding. Every clone gets a fresh MAC address and
   machine identifier, host-supplied entropy after restore, and its clock set
   from the host, with the measured offset recorded.
8. **Provenance and audit.** Each helper operation is a tool run: helper,
   engine, and macOS versions, golden image hash, configuration, timings,
   status, and truncation. Lifecycle events go to the case audit log.
9. **The VM panel.** A `packages/pi-extension` panel shows guests, network
   mode, running collections, results, and capture status, using widgets, a
   non-capturing overlay, footer status, a shortcut, and a `/vms` command. It
   takes Velociraptor's server-and-GUI role as a view only: actions go
   through tools and the permission gate, so the user and the agent drive the
   same operations.
10. **Guest wire format.** vmd and the guest agent exchange frames over vsock:
    a 4-byte length, a small JSON header (type, request id, sequence), and
    optional raw bytes. Every frame has caps on header size, chunk size, and
    total bytes per file, plus timeouts; a frame that breaks them ends the
    connection. This keeps the parser that faces hostile data small enough to
    fuzz thoroughly, which is why gRPC is not used on this side.
11. **Repository layout and provenance.** The helper lives in `apps/vmd/`
    (Swift package, no third-party dependencies, its entitlements file
    tracked), the guest agent in `guest/agent/`, golden image recipes in
    `images/`, and the protocol schema in `schemas/vmd-protocol/`. Built
    binaries and images are never committed. The build embeds
    `git describe --always --dirty`; the helper reports it in
    `capabilities` and in every tool run, so results trace to the exact
    source, and dirty builds are visible.
12. **Guest agent language: open.** Go cross-compiles to Linux, Windows, and
    macOS guests with the installed toolchain. Swift would share protocol
    types with the helper, but needs the Static Linux SDK for Linux guests and
    a Windows build host for Windows guests. Decided before the agent is
    built.
13. **Helper confinement.** The helper runs under a Seatbelt profile with
    VZ's documented needs (`mach-lookup` of
    `com.apple.Virtualization.VirtualMachine`, sandbox extensions, the run
    directory), labelled a heuristic layer per ADR 0003. App Sandbox under
    launchd is a later option.

## Consequences

- The repository gains a Swift component and a local build and sign step.
- A detonated sample can kill or impersonate the guest agent; the design
  relies on host-side and outside-in evidence for anything after detonation.
- Intel Macs get clone-and-boot or QEMU warm state, not VZ restore.
- The helper is the most privileged Aïdi process; its protocol needs strict
  parsing tests, fuzzing, and its own threat model.
- The panel adds UI state that must never become a source of truth.

## Alternatives considered

### VZ inside the Node process

Rejected. It needs a native addon and grants the virtualization entitlement
to the whole harness, including model-driven code paths.

### Reuse Velociraptor's client and server

Rejected. It needs a TCP network to a server, would put an AGPL server in the
lab, and trusts its clients by design.

### SSH over the lab network, or Lima and Tart agents

Rejected. SSH needs a network path into the guest, and existing agents are
reachable from inside the guest or come with shared folders enabled.

## Security and forensic impact

The entitlement lives in one small, auditable process. Guests receive only an
allowlisted set of devices, data leaves only through hashed streams, and
guest-reported data is never promoted to fact. Every guest is single use, and
uniqueness steps keep clones from sharing secrets or misleading timestamps.
