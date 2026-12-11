# The in-guest agent: transport, language, and prior art

> Research note for Aïdi. Last reviewed 2026-12-11.
>
> Scope: how `aidi-vmd` talks to a small agent inside each guest, for every
> engine and guest OS; what Go gives and lacks for it; how to build it offline
> and traceably; what existing guest agents teach; and how to keep the agent
> hard to abuse inside a hostile guest. Feeds ADR 0006 (decisions 4, 10, 12).
>
> Method: three parallel web research passes (transports, prior art, Go build
> and hardening) over primary sources, cross-checked against each other and,
> where possible, against this Mac: an Intel MacBookPro16,2 on macOS 15.7.7
> with QEMU 11.0.0 (Homebrew), Go 1.27.4 (Homebrew), and the Command Line
> Tools SDK 15.5. Nothing was downloaded or installed for this note.

Source tags: **[Apple]** Apple documentation, **[DTS]** Apple staff on the
developer forums, **[src]** source code, **[doc]** official project or vendor
documentation, **[maint]** a maintainer or vendor engineering post, **[3p]** a
blog, issue, forum, or aggregator, **[local]** observed on the Mac above,
**[inference]** reasoning, not a source.

## Executive conclusion

1. **Two transports, one protocol.** VZ guests (Linux, and macOS on Apple
   silicon) use vsock. QEMU guests (Windows, and Linux under QEMU) use a
   virtio-serial port, because QEMU on a macOS host has no vsock device at
   all [local]. The framing is designed for the weaker channel, a single byte
   stream that may hold stale bytes, so it runs unchanged over both.
2. **Go, standard library only, for now.** Linux vsock needs about fifty lines
   of raw system calls; virtio-serial is a plain file on Linux and Windows;
   Windows start-up uses a scheduled task. `golang.org/x/sys` (BSD-3-Clause)
   becomes necessary only for macOS-guest vsock or a real Windows service,
   and then only vendored, pinned, and fetched once with the user's approval.
3. **Offline, traceable builds.** `GOTOOLCHAIN=local`, `GOPROXY=off`,
   `CGO_ENABLED=0`, `-trimpath`. The host records the SHA-256 of the binary it
   puts into a golden image; the agent's own report of its identity is never
   trusted.
4. **The agent is small on purpose.** Four commands (hello, run-collector,
   stream-file, heartbeat), no exec or shell, no file writes, no network
   listener, symlinks refused, every read bounded. Every comparable agent that
   offers "run any command" treats it as its most dangerous feature.
5. **No authentication survives detonation.** A per-boot secret proves who
   answers only until malware has root. After detonation, agent output is a
   signal, not a fact, and tampering is detected from outside the guest.

## 1. Transport per engine and guest

| Engine / guest | Channel | Guest side | Host side |
| --- | --- | --- | --- |
| VZ / Linux (Intel, Apple silicon) | vsock | listens on a fixed port, accepts only peer CID 2 | `VZVirtioSocketDevice.connect(toPort:)` |
| VZ / macOS (Apple silicon only) | vsock | same Go code, Darwin `sockaddr_vm` | same |
| QEMU / Windows | virtio-serial | opens `\\.\Global\NAME` (virtio-win `vioserial` driver) | chardev Unix socket owned by `aidi-vmd` |
| QEMU / Linux | virtio-serial | opens `/dev/virtio-ports/NAME` | same |

### VZ vsock

- The host connects to a guest port with `connect(toPort:)`; guest-initiated
  connections reach the host only if it registers `setSocketListener(_:forPort:)`
  [Apple][local SDK header]. Aïdi registers no listener, so the guest cannot open
  a connection to the host [inference].
- `connect(toPort:)` "does nothing" when the guest is not listening [local SDK
  header], so `aidi-vmd` needs its own timeout.
- Every VZ guest has CID 3, the host is CID 2, and the host cannot read the
  guest CID [DTS]. One socket device per VM; all VM calls on the VM's queue
  [Apple].
- The API has no architecture restriction (macOS 11 and later) [Apple]; Apple
  does not state that behaviour is identical on Intel and Apple silicon.
- A community report describes a macOS 26.4.1 guest silently losing most of a
  128 MiB non-blocking write to the host on Apple silicon [3p]. Unconfirmed,
  but it is one more reason to acknowledge file chunks and hash on the host.

### QEMU on a macOS host has no vsock

- This QEMU 11.0.0 lists no vsock device for x86_64 or aarch64 guests, only
  `virtio-serial-pci`, `virtserialport`, and `virtconsole` [local].
- `vhost-vsock` needs the Linux host kernel [maint, QEMU issue tracker];
  vhost-user on POSIX hosts exists, but no macOS vhost-user-vsock backend was
  found [3p].
- virtio-serial is what the QEMU guest agent uses: host
  `-device virtio-serial -chardev socket,path=…,server=on,wait=off,id=X
  -device virtserialport,chardev=X,name=NAME`; guest `/dev/virtio-ports/NAME`
  on Linux (a udev symlink), `\\.\Global\NAME` on Windows [doc][src].
- Windows' own vsock provider (virtio-win `viosock`) is documented only with
  `vhost-vsock-pci`, which needs a Linux host, and has recent stability bugs
  [doc][3p]. Not usable here.

### Behaviour of virtio-serial that the protocol must absorb

- A port opens exclusively on Linux; a second `open` fails with `EBUSY`
  [src, `virtio_console.c`]. Windows reports "access denied" to a second
  opener [3p]. Whoever opens first owns the port.
- While the host side is disconnected, reads return end-of-file and poll
  reports a hang-up; writes block until the host connects [src]. The agent
  must back off rather than spin.
- Bytes from an earlier host session can remain buffered. qemu-ga solves this
  with a 0xFF flush byte and `guest-sync-delimited` [doc].

## 2. One framing protocol for both channels

Requirements that follow from section 1 [inference unless tagged]:

- **One session at a time,** even on vsock, with an idle timeout and clean
  end-of-file handling. Tart fixed a leak of idle vsock connections in its
  agent [3p].
- **Sync at session start:** the host sends a magic value and a fresh nonce;
  both sides discard bytes until the nonce is echoed. This replaces qemu-ga's
  0xFF workaround with something length-framed.
- **Frames:** magic, protocol version, type, request id, length, then a small
  JSON header and optional raw bytes. The length is checked against a hard cap
  **before** any buffer is allocated. hcsshim shows no visible cap before
  allocation [src]; ttrpc caps messages at 4 MB [doc]; qemu-ga added a 48 MB
  read cap after CVE-2018-12617 [3p].
- **Handshake:** minimum and maximum protocol version (as hcsshim's
  `NegotiateProtocol` does [src]), the agent's build identity, boot id, and
  collector names and versions. Differences from what the host installed are
  recorded as signals.
- **Files:** chunked by offset and length, each chunk acknowledged, a total
  cap per file, explicit `truncated` and `partial` flags, SHA-256 computed on
  the host from the bytes received.
- **The host never blocks on the agent.** libvirt held a lock while waiting on
  qemu-ga, so a malicious agent could stall the daemon (CVE-2019-20485) [3p].
  Every call has a deadline.

## 3. Go: what the standard library gives and lacks

- `syscall.AF_VSOCK` (0x28) is defined for linux on arm64, loong64, mips,
  mipsle, ppc64le, riscv64, and s390x, **not amd64** [local]. There is no
  `SockaddrVM` type [local].
- Programs cannot supply their own address type to `syscall.Bind` or
  `Connect`: the `Sockaddr` interface has an unexported method ("only we can
  define Sockaddrs") [local, `syscall_unix.go`]. Standard-library vsock on
  Linux therefore means raw `socket`, `bind`, `listen`, `accept`, and
  `getpeername` calls with a hand-written 16-byte `sockaddr_vm`, then
  `os.NewFile` on a non-blocking descriptor so deadlines work [src][inference].
- macOS guests have `AF_VSOCK` (40) and `<sys/vsock.h>` [doc, XNU vsock(4)].
  Go makes Darwin system calls through libSystem, and the address layout has an
  extra length byte, so raw calls there are fragile [3p]. `x/sys/unix` has had
  Darwin `SockaddrVM` since 2021 [src].
- virtio-serial needs no special calls: `os.OpenFile` on the device path.
  Deadlines should work on Linux character devices through the poller
  [src][inference, untested]. On Windows, Go 1.25 and later give overlapped
  handles asynchronous I/O and deadlines, and Go 1.26 lets `os.OpenFile` ask
  for overlapped I/O [doc]; that this yields deadlines on the virtio port is
  untested.
- A Windows *service* must call `StartServiceCtrlDispatcher` within 30
  seconds [doc, Microsoft], which needs `x/sys/windows/svc`. A scheduled task
  at start-up running as SYSTEM needs nothing, provided `ExecutionTimeLimit`
  is `PT0S` (the default stops a task after 72 hours) and restart-on-failure
  is set [doc, Microsoft].

### Dependency options

| Option | Licence | Covers | Cost |
| --- | --- | --- | --- |
| Standard library only | BSD-3 (Go) | Linux vsock (raw), virtio-serial (Linux, Windows), scheduled task | ~50 lines of careful syscall code |
| `golang.org/x/sys` | BSD-3-Clause | Linux and Darwin `SockaddrVM`, `windows/svc` | one download, vendored and reviewed on every bump |
| `github.com/mdlayher/vsock` | MIT | Linux vsock on top of x/sys | two modules instead of one; Linux only |

## 4. Building offline and traceably

- **Toolchain downloads.** With `GOTOOLCHAIN=auto`, the default in this Go's
  `go.env` [local], a `go` or `toolchain` line newer than the local Go makes
  `go` fetch a toolchain. `GOTOOLCHAIN=local` turns that into an error
  [doc]. `GOPROXY=off` forbids module downloads [doc]. `-mod=vendor` reads
  only `vendor/` and does not verify the vendored files themselves, so their
  integrity rests on git review [doc].
- **Reproducibility.** Since Go 1.21 the toolchain is reproducible, and for
  programs without C code the Go team describes a reproducible build as
  `CGO_ENABLED=0 go build -trimpath` [maint, Go blog 2023-08-28]. That two Macs
  produce byte-identical agent binaries is expected but must be confirmed by
  building twice and comparing SHA-256 [inference]. Everything must match: Go
  version, `GOOS`/`GOARCH`, `GOAMD64`/`GOARM64`, `GOEXPERIMENT`, tags, flags,
  source.
- **Provenance.** `-buildvcs` embeds `vcs.revision`, `vcs.time`, and
  `vcs.modified`; Go 1.24 and later also derive the module version, adding
  `+dirty` [doc]. Go decides "modified" from `git status --porcelain`, which
  lists untracked files, while `git describe --dirty` (used by
  `scripts/build-vmd.zsh`) ignores them: with an untracked `CLAUDE.md`, the
  first says modified and the second says clean [local]. The agent build must
  pick one rule and the helper must use the same one. With `-trimpath`, values
  set through `-ldflags -X` do not appear in `go version -m` (Go issue 52372)
  [src]. The host stores each binary's SHA-256 and `go version -m -json`
  output at build time; what the agent reports about itself is a claim.
- **Minimum guest OS.** Go 1.27 needs Linux 3.2 or later, Windows 10 or
  Server 2016 or later, and macOS 13 or later [doc]. vsock in the guest kernel
  (Linux 4.8 or later) is the tighter Linux limit [inference]. A macOS 12 guest
  would need an agent built with Go 1.26.
- **Footprint.** A stripped minimal Go binary is around 1.2 to 1.8 MB [3p];
  the agent is likely 2 to 4 MB per target [inference, to measure]. Antivirus
  false positives on Go binaries are "common… especially on Windows" [doc, Go
  FAQ], which matters only if Defender stays on in a guest.
- **Telemetry.** Go telemetry defaults to local-only collection and never
  uploads [doc].

## 5. Hardening against hostile input

- Read a frame with a hard maximum before decoding it; JSON decoders in Go
  have no input size limit of their own [doc].
- In this Go 1.27.4 the classic `encoding/json` decoder is active; the v2
  implementation is behind `GOEXPERIMENT=jsonv2` [local, build tags in
  `encoding/json`]. Use `DisallowUnknownFields`, small fixed header types, and
  a nesting limit enforced by the schema, not by the decoder's default.
- A panic in any goroutine ends the process: recover per request, and set a
  memory limit (`GOMEMLIMIT`) [3p].
- `go test -fuzz` is built in, coverage-guided on amd64 and arm64, offline,
  and keeps failing inputs as regression tests [doc]. The frame parser on
  both sides gets a fuzz target.
- Telemetry Complexity Attacks (arXiv 2511.04472, WOOT 2026) drove 7 of 18
  analysis and EDR products into denial-of-analysis with oversized or deeply
  nested data [3p, abstract]. The host-side parser needs the same caps as the
  agent.

## 6. Prior art

| Project | Language, licence | Transport and protocol | Lesson for Aïdi |
| --- | --- | --- | --- |
| Lima guest agent | Go, Apache-2.0 | virtio-port, vsock, or Unix socket; gRPC; agent listens | No exec or file read. Its vsock peer check fails **open** when type assertions fail [src]. |
| Tart guest agent | Go; licence reported as FSL-1.1-ALv2 (not open source) | vsock, gRPC `Exec`/`Signal`/`ResolveIP` | Peer-CID check fails **closed** with `getpeername` [src]. Exec needs a non-removable wrapper. Ideas only. |
| QEMU guest agent | C, GPL | virtio-serial, JSON (QMP-like), 0xFF resync | Deny-by-default with `--allow-rpcs`; file reads capped at 48 MB after a CVE; `guest-exec` disputed as "the feature" [doc][3p]. Ideas only. |
| Kata agent | Rust, Apache-2.0 | ttrpc over vsock, 42 RPCs | Moved from gRPC to ttrpc for size; per-request Rego policy denies exec in confidential mode; recent symlink CVEs in `CopyFile` and virtiofs [doc][src]. |
| firecracker-containerd agent | Go, Apache-2.0 | ttrpc over vsock | No authentication [src]. |
| hcsshim GCS | Go, MIT | hvsock; 16-byte header plus JSON; guest dials host | Version negotiation; no visible size cap before allocation [src]. |
| CAPE agent | Python, GPLv3 | HTTP on 0.0.0.0:8000, `/execute`, no auth | A TCP listener with a recognisable banner is detectable and probed by malware [src][3p]. Ideas only. |
| Velociraptor client | Go, AGPL-3.0 | client-initiated HTTPS, signed messages | Named, typed, versioned collection recipes with per-run limits and explicit cancelled or truncated status; exec gated by a separate permission [doc]. Ideas only. |
| DRAKVUF | C, GPLv2 with exceptions | none (agentless, Xen VMI) | Agentless is less detectable, but needs Xen; VZ and QEMU-on-macOS offer no comparable introspection [doc][inference]. |

Licences: Lima, ttrpc, firecracker-containerd, and Kata (Apache-2.0) and
hcsshim (MIT) may be studied closely; Aïdi reimplements rather than copies.
qemu-ga, CAPE, Velociraptor, DRAKVUF, and the Tart agent are ideas only.

## 7. Security against a hostile guest

- **Squatting.** Any guest process can bind a free vsock port of 1024 or above;
  root malware can kill the agent and take its port [doc][inference]. On
  virtio-serial, whoever opens first owns the port [src]. The host therefore
  connects before detonation and holds one long-lived session.
- **Loopback.** A Linux guest process can reach a local vsock listener through
  `VMADDR_CID_LOCAL` [doc]. The agent accepts only peer CID 2 and fails closed
  when the check cannot be made.
- **No exec.** `run-collector` takes a collector name and typed parameters
  checked against a schema compiled into the agent. A collector that needs a
  system tool spawns it with a fixed argument vector. No shell, no file
  writes, no tunnel, no self-update.
- **Read-only file access that refuses symlinks:** `O_NOFOLLOW` (or `openat2`
  with `RESOLVE_NO_SYMLINKS` on Linux), never `chown`, and a symlink found is
  reported as an observation. Recent CVEs in Kata (`CopyFile`), virtiofs, and
  qemu-ga (`guest-ssh-add-authorized-keys`) all came from following symlinks
  [3p, single pass].
- **Authentication, honestly.** None of the agents studied authenticates over
  vsock beyond the peer CID [src]. A per-boot secret injected at provisioning
  helps before detonation and against unprivileged impostors; after root
  compromise it proves nothing.
- **Tampering made visible from outside:** a host-driven heartbeat with nonce
  and sequence number, recorded gaps, the same collector run before and after
  detonation and diffed, connection events logged by `aidi-vmd`, and the agent
  binary's hash checked by reading the guest disk from the host after
  shutdown, never from the agent's report.
- **The host owns the phase.** The "detonated" latch lives in the host's state
  machine, as qemu-ga restricts commands while filesystems are frozen [doc].
  Stopping the agent at detonation and collecting afterwards from host-side
  snapshots is an option.
- **Hiding.** A neutral, documented service name and no TCP port defeat lazy
  blocklists (one 2026 stealer blocklists sandbox and VM guest-tool process
  names [3p]). The virtio device, a resident process, and hypervisor
  fingerprints cannot be hidden, and hiding conflicts with provenance. Evasive
  behaviour is recorded as a finding.

## 8. Starting at boot

| Guest | Mechanism | Notes |
| --- | --- | --- |
| Linux | systemd unit, `Restart=always` | baked into the image at build time |
| macOS | LaunchDaemon with `KeepAlive` | `KeepAlive` implies `RunAtLoad`; do not fork [doc, man page] |
| Windows | scheduled task at start-up as SYSTEM | `ExecutionTimeLimit=PT0S`, restart on failure; a real service needs `x/sys/windows/svc` |

None of these is a security boundary: malware can kill or replace any of
them. Installing at image-build time avoids repair paths such as qemu-ga's
Windows installer flaw (CVE-2023-0664) [doc].

## Contradictions and corrections

1. An earlier statement in this project said the Go standard library defines
   `AF_VSOCK` only for linux/arm64. It is defined for seven Linux
   architectures, and not for amd64 [local].
2. One research pass stated that `encoding/json` in Go 1.27 runs on the v2
   implementation. In the installed Go 1.27.4 the v2 decoder is behind
   `GOEXPERIMENT=jsonv2` [local].
3. A search summary claimed macOS has no `AF_VSOCK`; the XNU header, man page,
   `x/sys/unix`, and Apple staff all show it does [doc][src][DTS].
4. Lima's documentation says QEMU guests use virtio-port; a third-party wiki
   says vsock. The documentation and the local QEMU device list agree on
   virtio-serial [doc][local].
5. A claim that a VZ vsock descriptor dies with its `VZVirtioSocketConnection`
   comes from an unmerged pull request disputed by a maintainer [3p].

## Not verified

- That two Macs build byte-identical agent binaries for one commit.
- Deadlines on a virtio-serial port opened with `os.OpenFile`, on Linux and
  Windows.
- VZ vsock and virtio-serial throughput on this Mac (no published figures for
  either; a 2019 Linux-host vsock benchmark reports 5 to 25 Gbps [3p]).
- The VZ vsock write-loss report and its conditions.
- Reported by a single research pass and not cross-checked: Go 1.27.5
  (2026-12-08) fixing CVE-2026-97050 in `encoding/json`; the Tart guest agent's
  move to a source-available licence; CVE-2026-12080 (qemu-ga),
  CVE-2026-41326 and CVE-2026-47243 (Kata).
- Whether macOS guests treat vsock ports below 1024 as privileged.

## Sources

Transports:
[VZVirtioSocketDevice](https://developer.apple.com/documentation/virtualization/vzvirtiosocketdevice),
[connect(toPort:)](https://developer.apple.com/documentation/virtualization/vzvirtiosocketdevice/connect(toport:completionhandler:)),
[Apple forum: guest CID](https://developer.apple.com/forums/thread/772288),
[XNU vsock(4)](https://keith.github.io/xcode-man-pages/vsock.4.html),
[vsock(7)](https://www.man7.org/linux/man-pages/man7/vsock.7.html),
[virtio_console.c](https://raw.githubusercontent.com/torvalds/linux/master/drivers/char/virtio_console.c),
[QEMU vhost is Linux-only (2019)](https://lists.nongnu.org/archive/html/qemu-devel/2019-02/msg02792.html),
[QEMU issue 2095](https://gitlab.com/qemu-project/qemu/-/issues/2095),
[qemu-ga manual](https://www.qemu.org/docs/master/interop/qemu-ga.html),
[qemu-ga protocol reference](https://www.qemu.org/docs/master/interop/qemu-ga-ref.html),
[qga/main.c](https://qemu.googlesource.com/qemu/+/refs/heads/master/qga/main.c),
[virtio-win viosock issue 1623](https://github.com/virtio-win/kvm-guest-drivers-windows/issues/1623),
[virtio-win SSH over vsock](https://virtio-win.github.io/Knowledge-Base/SSH-over-VSock.html),
[Lima internals](https://lima-vm.io/docs/dev/internals/),
[vsock write-loss report](https://gist.github.com/groundwater/db1ae70c5a9b90e39e1143a967bc0ef7),
[vsock benchmark 2019](https://lists.openwall.net/netdev/2019/04/04/121).

Go:
[Go 1.27 release notes](https://go.dev/doc/go1.27),
[Minimum requirements](https://go.dev/wiki/MinimumRequirements),
[Reproducible toolchains](https://go.dev/blog/rebuild),
[Toolchains](https://go.dev/doc/toolchain),
[Modules reference](https://go.dev/ref/mod),
[cmd/go](https://pkg.go.dev/cmd/go),
[Go telemetry](https://go.dev/doc/telemetry),
[Go fuzzing](https://go.dev/doc/security/fuzz/),
[Go FAQ](https://go.dev/doc/faq),
[x/sys/unix](https://pkg.go.dev/golang.org/x/sys/unix),
[x/sys Darwin SockaddrVM commit](https://go.googlesource.com/sys/+/1a26e0398eed5ca1bca5a68bf9d6b975a5627059),
[x/sys/windows/svc](https://pkg.go.dev/golang.org/x/sys/windows/svc),
[mdlayher/vsock](https://pkg.go.dev/github.com/mdlayher/vsock),
[StartServiceCtrlDispatcherW](https://learn.microsoft.com/en-us/windows/win32/api/winsvc/nf-winsvc-startservicectrldispatcherw),
[Task ExecutionTimeLimit](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-executiontimelimit),
[launchd.plist(5)](https://keith.github.io/xcode-man-pages/launchd.plist.5.html),
[oss-security 2026-12-08](https://openwall.com/lists/oss-security/2026/12/08/7).

Prior art:
[Lima guest agent daemon](https://github.com/lima-vm/lima/blob/master/cmd/lima-guestagent/daemon_linux.go),
[Lima guest service proto](https://github.com/lima-vm/lima/blob/master/pkg/guestagent/api/guestservice.proto),
[Tart guest agent](https://github.com/cirruslabs/tart-guest-agent),
[Tart vsock listener](https://github.com/cirruslabs/tart-guest-agent/blob/main/internal/vsock/listener.go),
[ttrpc protocol](https://github.com/containerd/ttrpc/blob/main/PROTOCOL.md),
[Kata agent proto](https://github.com/kata-containers/kata-containers/blob/main/src/libs/protocols/protos/agent.proto),
[Kata agent policy](https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-the-kata-agent-policy.md),
[firecracker-containerd agent](https://github.com/firecracker-microvm/firecracker-containerd/blob/main/agent/main.go),
[hcsshim GCS](https://github.com/microsoft/hcsshim/blob/main/cmd/gcs/main.go),
[hcsshim protocol](https://github.com/microsoft/hcsshim/blob/main/internal/guest/prot/protocol.go),
[CAPE agent](https://github.com/kevoreilly/CAPEv2/blob/master/agent/agent.py),
[CAPE agent docs](https://capev2.readthedocs.io/en/latest/installation/guest/agent.html),
[VB2016 sandbox detection paper](https://virusbtn.com/uploads/pdf/magazine/2016/VB2016-Chailytko-Skuratovich.pdf),
[Velociraptor artifacts](https://docs.velociraptor.app/docs/artifacts/),
[Velociraptor resource limits](https://docs.velociraptor.app/docs/artifacts/resources/),
[Velociraptor artifact security](https://docs.velociraptor.app/docs/artifacts/security/),
[DRAKVUF Sandbox](https://github.com/CERT-Polska/drakvuf-sandbox),
[Telemetry Complexity Attacks](https://arxiv.org/abs/2511.04472),
[Red Hat CVE-2019-20485](https://access.redhat.com/security/cve/CVE-2019-20485),
[Red Hat bug 2167423 (CVE-2023-0664)](https://bugzilla.redhat.com/show_bug.cgi?id=2167423).
