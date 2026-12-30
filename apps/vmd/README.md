# aidi-vmd

Aïdi's VM helper: a small Swift program and the only component that uses Virtualization.framework or launches QEMU (ADRs 0005 and 0006). It imports no repository package; the harness reaches it only through the protocol in `schemas/vmd-protocol/`, using the client in `packages/tool-adapters/src/vmd.ts`.

## Status

Milestones 1 and 2 work: the helper reports what this Mac can do, and boots and destroys air-gapped Linux guests.

| Method | Purpose |
| --- | --- |
| `vmd.hello` | Protocol handshake: the client asks for `aidi-vmd/1`, the helper confirms or answers -32000 |
| `vmd.capabilities` | Host architecture and macOS version, whether Virtualization.framework is supported and the binary is entitled, guest limits, and platform features (save and restore, macOS guests, Rosetta, nested virtualization) |
| `vm.show` | Opens a watch-only window with the guest's screen, or brings it to the front. Only for a guest created with `screen` |
| `vm.create` | Clones a golden disk into a new run folder. `screen` adds a graphics device. `purpose` is `run` for a normal guest or `prepare` for the one boot that prepares an image |
| `vm.start`, `vm.stop` | Begin booting or shutting down, and answer at once |
| `vm.destroy` | Deletes a guest that is not running, or an orphaned one |
| `vm.status` | This session's guests and any orphaned ones |
| `vm.event` | Notification of every guest state change, numbered from 1 |

A guest gets 2 virtual CPUs, 1 GiB of memory, a copy-on-write clone of a golden disk, a read-only cloud-init seed disk, a one-way serial log of at most 16 MiB, an entropy device, and a vsock device. With `screen` it also gets a graphics device, but never a keyboard or pointer (ADR 0014). It has no network device. Because Ubuntu waits two minutes for a network before it offers a login, the seed adds a dummy interface that exists only inside the guest. The seed creates no account.

The vsock device carries one thing: a shell for the user (ADR 0017). While a guest runs, the helper passes the guest's `sshd` on as `ssh.sock` in the run folder, for `aidi vm ssh`. The helper always dials; a guest cannot call the Mac.

Each guest lives in `~/.aidi/runs/<name>/`, which `vm.destroy` deletes. The helper destroys every guest when its input closes or it receives SIGTERM, SIGINT, or SIGHUP. If it is killed outright, the folder it leaves is reported as `orphaned`, and any later session can destroy it.

### Prepared images

A stock cloud image repeats its first-boot setup in every guest. A bake therefore boots the stock image once with purpose `prepare`: the guest finishes that setup, switches off cloud-init, snapd, and other services that are useless offline, removes its machine id, random seed, and SSH host keys so clones do not share them, sets up the shell, and powers off. The harness stores the resulting disk as a second golden image and prefers it.

Measured on the development Mac (Intel) on 2026-12-23, over five boots: login prompt after 7.3 to 9.1 seconds, down from 13 to 18, and a clean shutdown and delete in about 1.1 seconds, down from about 20.

Known gaps:

- A guest cloned from an unprepared image and stopped within seconds of its login prompt is still finishing first boot. It ignores the shutdown request and is forced off after 20 seconds. Prepared images do not have this problem.
- `running` means the virtual CPUs run. Only the serial log suggests that a guest finished booting.
- The buffer of past events and `stale_cursor` (ADR 0006 decision 14) are not built: events travel over a pipe that cannot drop them, and the client ends the session if a number is skipped.
- The helper is not yet under its own Seatbelt profile (decision 13).

Features are reported by the framework or derived from the platform. They are not proven by booting a guest.

## Roadmap

Each milestone is a thin slice that works end to end before the next starts. Linux under Virtualization.framework comes first because it needs no download and no Windows decision.

| Milestone | Delivers | Blocked on |
| --- | --- | --- |
| M2 (done) | Boot and destroy one air-gapped Linux guest, with a copy-on-write clone per run, operation receipts, guest states, and numbered events. Accepted by `aidi vm boot-check ubuntu-24.04 --count 20`. | |
| M3 | The Go guest agent answers `hello` and `heartbeat` over vsock, with the framing of decision 10; installed into the image at build time. | M2 |
| M4 | Fixed collectors and acknowledged file streaming, hashed on the host; results enter the case through the harness as derived artifacts with tool runs. | M3 |
| M5 (partly done) | `vm_collect` and the panel's collections and captures. The listing, starting, logging, stopping, and panel parts are done. | M4 |
| M6 | The QEMU backend and the Windows golden image. | The Windows decisions in `docs/research/windows-lab-guests.md` section 10 |
| M7 | The network cable and appliance (ADR 0007). | M5 |
| M8 (partly done) | Warm starts. One guest booted ahead of time works (`/vms warm`, ADR 0014); restoring a saved one does not exist yet. | The restore validation test |

Golden images are baked by the harness (`aidi vm image bake <recipe>`), so the helper needs neither network access nor an image parser (see `images/README.md`).

Part of M5 came early (ADR 0010): the agent tools `vm_list`, `vm_start`, `vm_log`, `vm_stop`, and `vm_panel`, and the `/vms` panel, which lists real images and guests and starts and stops them. The agent acts inside a guest only after M3 and M4.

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
