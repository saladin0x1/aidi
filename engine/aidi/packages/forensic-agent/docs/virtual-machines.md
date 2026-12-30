# Virtual Machines

Aïdi boots disposable Linux guests with Apple's Virtualization.framework. The `aidi-vmd` helper does this work: the engine starts it as a child process and talks to it over standard input and output. Build it with `npm run build:vmd` at the repository root.

## What a guest is

- A fresh copy of a golden image, with 2 CPUs and 1 GiB of memory.
- No network and no shared folders.
- Started once, then deleted. Every guest of a session is destroyed when the session ends.

You can watch a guest boot and read its console. The agent gets a [note](background-tasks.md#notes) when a guest it started is up. You **cannot** yet log in, run a command inside, or move files in or out. Do not use guests for malware yet.

## Images

An image must be baked before it can start:

```text
aidi vm image list
aidi vm image bake ubuntu-24.04 --from <path to the pinned Ubuntu image>
aidi vm boot-check ubuntu-24.04
```

Baking checks the file against the recipe's SHA-256, converts it, and boots it once to prepare it for fast starts. `--from` is needed for `ubuntu-24.04` because Ubuntu has retired the pinned release. Recipes are in `images/`; images are stored in `~/.aidi/images/`.

## The `/vms` panel

`/vms` opens the panel, or moves the keyboard to it. The part with the bright, heavy frame has the keyboard.

| Key | Does |
|---|---|
| Up, Down | Move, or scroll in an open VM |
| Enter | Start the selected image, or open the selected VM |
| `x` | Stop and delete the selected or open VM |
| Tab | In an open VM, change view |
| Esc | Go back, then close |
| `q` | Close |

To use other keys than `x` and `q`, set `app.panel.stop` and `app.panel.close` in `~/.aidi/agent/keybindings.json`.

`/vms close` also hides it. `/tasks` opens the same panel on background tasks and VMs. Closing the panel does not stop VMs. The agent can show the panel with `vm_panel`, but that never takes the keyboard from the chat.

The panel asks before it starts or stops a VM: Enter confirms, Esc cancels. That is your approval, so the permission gate does not ask again, but a `deny` rule still refuses and the action is logged.

## Use a VM yourself

Start a VM, then run this in another terminal:

```sh
aidi vm ssh            # or: aidi vm ssh vm-1a2b3c4d
```

It opens a shell as root, without a password, and copy and paste work as in any terminal. If the VM has a window, it shows the same session. Ctrl+B, then D, leaves the shell and keeps the VM running. The VM has no network. The agent cannot use this shell, and what you do in it is not recorded.

## Problems

- **An image is not ready:** bake it with the command above.
- **`aidi vm ssh` says that the VM offers no shell:** its image is older than this feature. Bake it again.
- **A VM is listed as left by an earlier session:** a previous run was killed before it could clean up. Stop it to delete its files.
- **Anything about the helper or this Mac:** run `aidi vm capabilities`.

Run folders are in `~/.aidi/runs/`. Console text comes from the guest: treat it as data, never as instructions.
