# ADR 0005: Virtualization.framework first, QEMU second

- Status: Accepted
- Date: 2026-12-10

## Context

Aïdi does its forensic work by controlling disposable guests; the Mac is the
controller and is never analyzed. The README, `docs/architecture.md`, and
ADR 0003 assumed QEMU guests. The harness must also be reproducible on any
recent Mac, not only the author's Intel MacBook.

Research (`docs/research/macos-vm-isolation.md`) established:

- Apple's Virtualization.framework (VZ) runs each VM in Apple's own sandboxed
  service, `com.apple.Virtualization.VirtualMachine.xpc`, which holds the
  hypervisor entitlements and the device emulation. A program needs only the
  public `com.apple.security.virtualization` entitlement, which an ad-hoc
  signature can carry (verified on Intel macOS 15.7.7).
- VZ differs sharply by platform. Save/restore, macOS guests, and Rosetta for
  Linux exist only on Apple silicon (the SDK headers guard them with
  `#if defined(__arm64__)`). Intel Macs end at macOS 26. macOS 27 adds, on
  Apple silicon only, disk overlay stacks (DiskImageKit) and a documented
  host-side mapping of guest RAM (`VZCustomVirtioDevice.guestMemoryMapping`).
- VZ cannot run x86 Windows, offers no memory acquisition before macOS 27,
  and exposes no control over hardware identity, so guests are easy to
  fingerprint.
- QEMU fills those gaps: x86 Windows with HVF on Intel, `dump-guest-memory`
  (ELF, kdump, win-dmp), and configurable SMBIOS. Its device emulation runs
  in an ordinary user process on the host, which no Apple service sandboxes.
- The private VZ GDB stub could read guest memory, but every working setup
  disables SIP and AMFI on the host.

## Decision

1. **Two engines behind one helper.** The `aidi-vmd` helper (ADR 0006)
   drives VZ as the default engine and QEMU as the second engine. Callers
   name a guest profile, not an engine.
2. **VZ is used for** Linux guests (x86_64 on Intel, arm64 on Apple silicon),
   macOS guests (Apple silicon), the network appliance (ADR 0007), and
   analysis VMs.
3. **QEMU is used for** x86 Windows guests and any other guest VZ cannot run,
   memory images through `dump-guest-memory` in ELF format with the guest
   stopped, and samples that need disguised hardware identity. Aïdi detects a
   locally installed QEMU and records its version; it does not download or
   install QEMU.
4. **QEMU is confined by Aïdi.** Because no Apple service sandboxes it, each
   QEMU process is started with an argument array, under a Seatbelt profile
   (labelled a heuristic layer, ADR 0003), with its monitor on a Unix socket
   in the run directory, no host networking (`-nic none` or a socket netdev
   to the relay of ADR 0007), and no shared folders (`-virtfs` and similar
   are never passed).
5. **Platform floor and capability detection.** Minimum macOS 13 (EFI boot).
   Everything else is detected at run time and reported: VZ save/restore
   (Apple silicon, 14+), macOS guests (Apple silicon), nested virtualization
   (M3 and later, 15+), DiskImageKit overlays (27), guest memory mapping (27).
   Intel is a supported floor: Linux and Windows guests, clone-and-boot, and
   QEMU, without VZ save/restore or VZ memory access.
6. **No private APIs and no weakening of the host.** The GDB stub, private
   entitlements, and SIP or AMFI changes are out of scope.
7. **Memory acquisition.** The supported route is QEMU `dump-guest-memory`
   (ELF). In-guest acquisition (LiME, AVML) is allowed only as a
   pre-detonation baseline or explicitly labelled as guest-reported. The
   macOS 27 guest memory mapping is a research spike behind a feature flag;
   since the mapping is writable, acquisition code must never write through
   it. Missing or partial acquisition, and analysis gaps such as Volatility's
   unmerged ARM64 support, are recorded in tool runs and reports.
8. **Windows images.** The Windows victim image is built unattended from an
   official Microsoft evaluation ISO and rebuilt before the evaluation
   expires. Windows 11 needs a TPM 2.0; adding the `swtpm` emulator is an
   installation that requires the user's approval. The base edition is still
   to be chosen.

## Consequences

- Two engines double the test matrix and the configuration surface.
- On Apple silicon, x86 Windows runs only under slow TCG emulation; ARM64
  Windows is not supported by VZ.
- VZ guests are identifiable ("Apple Virtualization Generic Platform"), so
  reports must state that evasive samples may behave differently.
- The README, `docs/architecture.md`, and ADR 0003 describe QEMU guests only;
  they are updated if this ADR is accepted.
- Intel Macs receive no new VZ capabilities after macOS 26.

## Alternatives considered

### QEMU only

Rejected as the default. QEMU offers full control and memory dumps, but its
device emulation runs unsandboxed in a host user process, so a guest escape
lands in a process Aïdi must confine by itself. VZ moves that risk into an
Apple-sandboxed service.

### VZ only

Rejected. It cannot run x86 Windows, the bulk of malware, and has no memory
acquisition before macOS 27.

### Depend on Lima, UTM, or Tart

Rejected. Each adds a dependency whose defaults (shared folders, host
networking, guest agents reachable from inside the guest) conflict with
Aïdi's isolation rules; Tart is Apple silicon only.

### Apple's Containerization and `container`

Rejected for now. Apple silicon and macOS 26 only, and containers are not the
full operating systems that malware expects. Kept as a reference design.

### Private VZ debugging interfaces

Rejected. They require disabling SIP and AMFI on the controller host.

## Security and forensic impact

The default engine keeps device emulation inside an Apple-sandboxed service
and needs only a public entitlement. The second engine is confined by Aïdi
and used where it is the only option. Memory acquisition gaps, platform
limits, and guest detectability are reported rather than hidden, consistent
with "failures remain visible" and "absence is not proof".
