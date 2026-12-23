# aidi-vmd

Aïdi's VM helper: a small Swift program and the only component that uses Virtualization.framework or launches QEMU (ADRs 0005 and 0006). It imports no repository package; the harness reaches it only through the protocol in `schemas/vmd-protocol/`, using the client in `packages/tool-adapters/src/vmd.ts`.

## Status

Milestone 1 implements the handshake and the capability report. It creates, starts, and touches no virtual machine.

| Method | Purpose |
| --- | --- |
| `vmd.hello` | Protocol handshake: the client asks for `aidi-vmd/1`, the helper confirms or answers -32000 |
| `vmd.capabilities` | Host architecture and macOS version, whether Virtualization.framework is supported and the binary is entitled, guest limits, and platform features (save and restore, macOS guests, Rosetta, nested virtualization) |

Features are reported by the framework or derived from the platform. They are not proven by booting a guest.

## Roadmap

Each milestone is a thin slice that works end to end before the next starts. Linux under Virtualization.framework comes first because it needs no download and no Windows decision.

| Milestone | Delivers | Blocked on |
| --- | --- | --- |
| M2 | Boot and destroy one air-gapped Linux guest: `vm.create`, `vm.start`, `vm.stop`, `vm.destroy`, `vm.status`, numbered `vm.event` notifications, operation receipts, and the guest states of ADR 0006 decision 14. Read-only image store under `~/.aidi/images/<sha256>/`, one copy-on-write clone per run under `~/.aidi/runs/`, boot disk, one-way serial log, and an entropy device only. Done when 20 boots in a row reach the login prompt in the serial log and leave nothing behind. | Nothing |
| M3 | The Go guest agent answers `hello` and `heartbeat` over vsock, with the framing of decision 10; installed into the image at build time. | M2 |
| M4 | Fixed collectors and acknowledged file streaming, hashed on the host; results enter the case through the harness as derived artifacts with tool runs. | M3 |
| M5 | Agent tools (`vm_start`, `vm_wait`, `vm_log`, `vm_collect`, `vm_stop`) behind the permission gate, and the VM panel. | M4 |
| M6 | The QEMU backend and the Windows golden image. | The Windows decisions in `docs/research/windows-lab-guests.md` section 10 |
| M7 | The network cable and appliance (ADR 0007). | M5 |
| M8 | Warm starts. | The restore validation test |

The image store of M2 exists: `aidi vm image bake <recipe>` runs in the harness, so the helper needs neither network access nor an image parser (see `images/README.md`). Per-run clones and booting are still to come.

The protocol additions of M2 follow `docs/research/mistral-vibe-harness.md`: operation ids and receipts from the start, because changing a protocol later costs more than getting it right in its first version.

## Build

Every Mac builds and signs its own copy; no binary is distributed. The Xcode Command Line Tools are enough, and no Apple developer account is needed.

```text
npm run build:vmd        # or: zsh scripts/build-vmd.zsh
```

The script embeds `git describe --always --dirty` (reported as `helper.commit` in every reply that carries it), builds a release binary, copies it to `apps/vmd/bin/aidi-vmd`, ad-hoc signs it with `aidi-vmd.entitlements`, and fails if the signature carries anything other than `com.apple.security.virtualization`. An unsigned `swift build` binary runs but reports `entitled: false` and cannot start VMs.

Never add `com.apple.vm.networking`: guests get networking only through the file-handle cable (ADR 0007).

## Running

The harness starts the helper as a child process for one session. It reads one JSON-RPC 2.0 request per line on standard input, answers on standard output, and logs to standard error. It exits when standard input closes, so it never outlives the session. The only command-line argument is `--version`.

```text
aidi vm capabilities           # through the CLI
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"vmd.capabilities"}' | apps/vmd/bin/aidi-vmd
```

Input is parsed strictly: requests over 64 KiB, batches, unknown members, methods, or params are rejected with a JSON-RPC error rather than guessed at. Messages without an id are notifications, which JSON-RPC 2.0 forbids answering; the protocol defines none, so the helper logs and ignores them.
