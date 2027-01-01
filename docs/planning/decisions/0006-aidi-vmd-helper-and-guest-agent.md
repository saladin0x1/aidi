# ADR 0006: The `aidi-vmd` helper, the guest agent, and the VM panel

- Status: Accepted
- Date: 2026-12-10
- Amended: 2026-12-11 (decisions 4, 10, and 12: guest agent transport,
  framing, and language, from `docs/research/guest-agent.md`)
- Amended: 2026-12-12 (decision 2's daemon recipe and new decisions 14 and
  15: operations, guest states, numbered events, agent-facing VM tools, and
  concurrency, from `docs/research/mistral-vibe-harness.md`)
- Amended: 2026-12-23 (decision 3: a read-only seed disk; decision 15:
  `vm_log` waits, so there is no separate `vm_wait` yet)
- Amended: 2026-12-23 (decision 7: prepared golden images)
- Amended: 2027-01-01 (decision 4: the guest agent's `set-clock` command, named
  for decision 7's post-restore clock reseed; B11)
- Extended by: ADR 0012 (the agent is told when a guest it started is up or
  stops by itself)
- Amended by: ADR 0010 (decision 9: the panel is part of the engine)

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
   is a later option, for a warm pool that outlives a session. If adopted, it
   holds a lock file for its whole life (a second copy exits untouched),
   removes its private environment before starting any process, binds a
   mode 0600 socket inside its own mode 0700 run directory, and identifies
   each peer by the kernel's audit token, never by a reusable process id.
3. **A wiring allowlist.** A guest may receive only: a per-run boot disk
   overlay, a read-only first-boot seed disk written by the helper, read-only evidence or sample disks, one vsock device, a one-way
   serial log, the network of ADR 0007, and, when a window was asked for, a
   graphics device without any input device (ADR 0014). Never: shared directories, the
   Rosetta share, clipboard or display-agent channels, USB, audio, or port
   forwards.
4. **A minimal guest agent.** The agent never initiates control. Commands:
   hello, run-collector, stream-file, heartbeat, and set-clock (after a restore
   the host sends the current time, the agent sets the guest clock and reports
   the offset it applied, for decision 7); no exec or shell, no file writes, no
   tunnel, no self-update, and file reads refuse symlinks. Setting the clock is
   the one state change the agent makes, a bounded system call, not a file
   write. Every
   reply is framed, size-capped, and timed out. Agent output is recorded as
   an observation tagged pre- or post-detonation; post-detonation output is a
   signal only (ADR 0008). The channel depends on the engine, because QEMU
   on a macOS host has no vsock device:
   - VZ guests (Linux, and macOS on Apple silicon): the agent listens on a
     fixed vsock port and accepts only peer CID 2, failing closed when the
     check cannot be made; the host dials with `connect(toPort:)` and
     registers no socket listener, so the guest cannot connect to the host.
   - QEMU guests (Windows, and Linux under QEMU): a virtio-serial port whose
     host end is a chardev Unix socket owned by `aidi-vmd`; the agent opens
     the port exclusively at boot (`\\.\Global\NAME` on Windows,
     `/dev/virtio-ports/NAME` on Linux).
   The host opens one long-lived session before detonation and records
   connection events, heartbeat gaps, and handshake differences as signals.
   The agent binary's hash is checked from the guest disk on the host, never
   from the agent's own report.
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
   A golden image may be *prepared*: booted once, air-gapped, by the helper to
   finish the publisher's first-boot setup, stripped of per-machine
   identities, and stored as a new image whose manifest names its parent disk.
   It runs only the publisher's image and Aïdi's fixed script. Its hash is not
   reproducible, so provenance rests on the parent hash and the manifest.
8. **Provenance and audit.** Each helper operation is a tool run: helper,
   engine, and macOS versions, golden image hash, configuration, timings,
   status, and truncation. Lifecycle events go to the case audit log.
9. **The VM panel.** A panel in the engine shows guests, network
   mode, running collections, results, and capture status, using widgets, a
   non-capturing overlay, footer status, a shortcut, and a `/vms` command. It
   takes Velociraptor's server-and-GUI role as a view only: actions go
   through tools and the permission gate, so the user and the agent drive the
   same operations.
10. **Guest wire format.** One protocol runs unchanged over vsock and
    virtio-serial, designed for the weaker channel: a single byte stream that
    may hold bytes from an earlier session. Each session opens with a sync in
    which both sides discard input until a fresh host nonce is echoed, then a
    version handshake. Frames carry magic, version, type, request id, and a
    length checked against a hard cap before any allocation, then a small
    JSON header and optional raw bytes. One session at a time; file chunks
    are acknowledged, capped per file, flagged when truncated, and hashed on
    the host from the bytes received. Every call has a deadline and the host
    never blocks other work on the agent. This keeps the parser that faces
    hostile data small enough to fuzz on both sides, which is why gRPC is not
    used here.
11. **Repository layout and provenance.** The helper lives in `apps/vmd/`
    (Swift package, no third-party dependencies, its entitlements file
    tracked), the guest agent in `guest/agent/`, golden image recipes in
    `images/`, and the protocol schema in `schemas/vmd-protocol/`. Built
    binaries and images are never committed. The build embeds
    `git describe --always --dirty`; the helper reports it in
    `capabilities` and in every tool run, so results trace to the exact
    source, and dirty builds are visible.
12. **Guest agent language: Go.** Go cross-compiles static binaries for
    Linux, Windows, and macOS guests from the Mac with the installed
    toolchain; Swift would need the Static Linux SDK and a Windows build host.
    The agent uses the standard library only: raw system calls for Linux
    vsock, a plain file for virtio-serial, and a start-up scheduled task on
    Windows. `golang.org/x/sys` is added only when macOS-guest vsock or a real
    Windows service needs it, vendored and pinned, after the user approves the
    download. Builds never touch the network (`GOTOOLCHAIN=local`,
    `GOPROXY=off`, `CGO_ENABLED=0`, `-trimpath`); the host records each
    binary's SHA-256 and `go version -m` output at build time.
13. **Helper confinement.** The helper runs under a Seatbelt profile with
    VZ's documented needs (`mach-lookup` of
    `com.apple.Virtualization.VirtualMachine`, sandbox extensions, the run
    directory), labelled a heuristic layer per ADR 0003. App Sandbox under
    launchd is a later option.
14. **Operations, guest states, and events.** Every mutating request
    (`create`, `start`, `stop`, `destroy`, `exec`, `collect`, `capture`)
    carries a caller-chosen operation id. The helper keeps a receipt per
    operation keyed by that id and the SHA-256 of the request: a repeat
    returns the same receipt, and the same id with a different request is
    refused as a conflict. Before a side effect the helper records it as
    dispatched in the run directory, so after a crash it can tell "never
    started" from "may have started". Each guest is one validated state
    machine: `creating`, `booting`, `running`, `stopping`, `stopped`,
    `failed`, and `orphaned`, the last meaning the helper cannot confirm the
    guest is gone; an illegal transition is a helper bug and fails the
    operation. A stop is staged: a guest shutdown request, a grace period, a
    forced stop, removal of the overlay, and a report of anything left.
    State changes are pushed as `vm.event` notifications carrying a
    per-session sequence number. The helper keeps a bounded buffer of recent
    events; a client asks for events after a sequence number and receives
    them, or a `stale_cursor` error after which it reloads full state with
    `status`. When standard input closes or the helper receives SIGTERM, it
    stops every guest it started.
15. **Agent-facing VM tools and concurrency.** Long operations return at
    once with an operation id: `vm_start` does not wait for the guest to
    boot. A `vm_wait` tool sleeps until any guest event arrives or a deadline
    passes, and every notification names its guest and operation, so the
    agent never polls. Until operations beyond boot exist, `vm_log` with a
    wait serves this purpose, and `vm_stop` also destroys the guest. Serial logs and collection output are read by byte
    cursor (`vm_log`) from files the helper writes, never streamed into the
    conversation. The helper caps live guests and concurrent operations from
    host memory (initially two or three guests on a 16 GiB Mac) and refuses
    beyond the cap rather than queueing silently. Each guest has its own
    overlay and run directory; stopping the session stops every guest.

## Consequences

- The repository gains a Swift component and a local build and sign step.
- A detonated sample can kill or impersonate the guest agent; the design
  relies on host-side and outside-in evidence for anything after detonation.
- Intel Macs get clone-and-boot or QEMU warm state, not VZ restore.
- The helper is the most privileged Aïdi process; its protocol needs strict
  parsing tests, fuzzing, and its own threat model.
- The panel adds UI state that must never become a source of truth.
- Receipts, the dispatched record, and the event buffer add state the helper
  must keep consistent across crashes; it starts with the smallest set of
  states and receipts the milestones need.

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
