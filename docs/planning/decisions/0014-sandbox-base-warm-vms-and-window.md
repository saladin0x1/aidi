# ADR 0014: The sandbox base, warm VMs, and a watch-only window

- Status: decisions 1 to 4 accepted and built; decisions 5 to 8 proposed
- Date: 2026-12-30

## Context

An agent needs places to work that it cannot break out of, and it needs them
quickly. Aïdi has two: a sandboxed shell on the Mac (ADR 0004) and disposable
VMs (ADRs 0005 and 0006). Two things were missing. A VM took about 9 seconds to
become useful, and the user could read its console but not see its screen.

Firecracker is the usual model for fast, disposable VMs: start one, save its
memory, and restore that copy many times. It needs Linux and KVM, so it cannot
run on macOS. Aïdi can take the idea, not the program.

## Decision

Built:

1. **Two rooms, two jobs.** The sandboxed shell reads and examines files. It has
   no network, writes only in the case, and may not run a file of the case. A VM
   is the only place where a sample may ever run (ADR 0008).
2. **One warm VM, on request.** `/vms warm` boots one VM ahead of time. The next
   `vm_start` of that image gets it at once. Nobody used it before, so it is as
   fresh as a new one, and it is handed out only once. It is not automatic,
   because it holds 1 GiB of memory.
3. **A window that only shows.** `vm_start` with `window`, `/vms window`, and
   `aidi vm window` show a VM's screen on the Mac. The VM gets a graphics device
   and no keyboard, pointer, or clipboard, so nothing typed can reach it. Closing
   the window does not stop the VM. The title bar is Aïdi's; everything below it
   is drawn by the guest and is untrusted.
4. **The screen is opt-in.** A VM without a window has no graphics device. This
   extends the device list in ADR 0006, decision 3.

Proposed, each behind its own test or decision:

5. **Restore instead of boot, on Apple silicon.** Save one prepared VM and
   restore copies of it, as Firecracker does. Only after tests show that several
   restores work at once, that vsock works afterwards, and that each copy gets
   new randomness, a new machine identity, and the right time (ADR 0006,
   decision 7). Copies that share random numbers share keys.
6. **Intel Macs keep booting ahead.** Virtualization.framework cannot save a VM
   there. QEMU may, but this is untested.
7. **A pool that outlives a session.** It needs a background service with the
   rules of ADR 0006, decision 2, and a limit on memory.
8. **A shell inside the VM.** The guest agent of milestone M3 comes first. Then
   the user decides between fixed collectors only and any command. ADR 0006
   says both in different places (decisions 4 and 14), and this must be settled
   before M4.

## Consequences

- Measured on the development Mac (Intel) on 2026-12-30: a warm VM is handed
  over in 5 ms, and a new one shows its login prompt after 8.8 seconds.
- The helper starts AppKit, but only when the first window is asked for.
- A warm VM counts towards the limit of running VMs (three on a 16 GiB Mac).
- `vm.create` has a new required member, `screen`, and `vm.show` is a new method.
  The helper must be rebuilt together with Aïdi: `npm run build:vmd`.

## Alternatives considered

- **Firecracker in a Linux VM on the Mac.** Needs nested virtualization, which
  Intel Macs do not offer through Virtualization.framework.
- **A QEMU window.** QEMU comes with the Windows guests (milestone M6). A second
  engine only for a window is not worth it.
- **A window with a keyboard.** Rejected for now: it opens a path from the host
  into a hostile guest, and no account exists to log in to. ADR 0017 later
  added a shell over SSH; the window still takes no input.
- **Always keeping a VM warm.** Rejected: it takes memory from users who never
  asked for a VM.

## Security and forensic impact

A graphics device is more code between a hostile guest and the Mac. It runs in
Apple's separate VM process and exists only when a window was asked for. Nothing
flows from the window to the guest. What a window shows is not evidence: it is
not recorded, and a guest can draw anything.
