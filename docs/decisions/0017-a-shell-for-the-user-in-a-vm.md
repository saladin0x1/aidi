# ADR 0017: A shell for the user in a VM

- Status: Accepted
- Date: 2026-12-30

## Context

A VM showed a login prompt that nobody could get past. No account had a
password, and the window takes no input (ADR 0014). The VM could be watched but
not used, and text could not be copied out of it or pasted into it.

SSH solves this, because the user's own terminal already copies and pastes. But
a VM has no network, and should not get one only for a shell (ADR 0007).

## Decision

1. **SSH over vsock.** VZ gives a VM a direct channel to the program that owns
   it. ADR 0006, decision 3, already allows this one device. The VM's `sshd`
   listens there, on port 22. The VM still has no network device.
2. **The helper passes it on as a socket file,** `ssh.sock` in the VM's run
   folder. `aidi vm ssh [vm]` connects the Mac's own `ssh` to that file.
3. **No password.** The file is the lock: its folder has mode 0700 and the file
   0600, so only this user can open it. A password would be the same for every
   copy of the image, and so protect nothing.
4. **Only the Mac can call.** The helper registers no vsock listener, so a VM
   cannot open a connection to the Mac. At most four shells are open per VM.
5. **The VM gets nothing of the user's.** `ssh` runs without the user's
   settings, keys, agent, and forwarding, and refuses to ask for a password.
6. **The window shows the same session.** The VM's screen logs in by itself and
   joins the shell's `tmux` session, so others can follow in the window. It
   still takes no input (ADR 0014, decision 3).
7. **For the user only.** The agent has no tool for this. Whether an agent may
   run commands in a VM stays open (ADR 0014, decision 8).
8. **Images are made again.** The shell is set up when an image is prepared.
   `prepared.version` is now 2, and `aidi vm image bake` replaces version 1.

## Consequences

- Text can be copied and pasted, in any keyboard layout.
- Leaving the shell with Ctrl+B, D keeps the session. `exit` ends it, and the
  screen starts a new one.
- What the user does in the shell is not recorded. Nothing found that way is
  evidence until a recorded tool run finds it.
- The root account of the image has no password. Any program in the VM can
  become root, which ADR 0008 assumes of a sample anyway.
- Images of version 1 still boot, but `aidi vm ssh` tells the user to make the
  image again.

## Alternatives considered

- **A network card and normal SSH.** Rejected: a VM without a network is the
  main protection today.
- **A keyboard for the window.** Rejected: no copy and paste, and Linux would
  have to be told the Mac's keyboard layout.
- **A key pair for each VM.** It adds steps and protects nothing more: whoever
  can open the socket file could also read the key beside it.
- **Waiting for the guest agent (milestone M3).** It will have no shell at all
  (ADR 0006, decision 4).

## Security and forensic impact

This is the first channel that carries what a user types into a VM, and text
from it into the user's terminal. The guest is hostile, and its output can hold
control sequences, so the terminal is now exposed to it as with any SSH server.
Do not type or paste a secret into a VM. This does not make VMs ready for
malware (ADR 0016).
