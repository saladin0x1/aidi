# Security

The engine is not a sandbox. It runs as your user, and so do its extensions.

| Control | Protects | Does not protect |
|---|---|---|
| [Permission gate](forensic-policy.md) | You see and approve what the agent does | Text rules can be bypassed; an approved call has its tool's full power, and a [background task](background-tasks.md) keeps it while you do something else |
| [Frozen copies](cases.md#evidence) | Tools read a hashed copy, so the originals cannot be changed and the case keeps what was read | Files outside the case folder |
| [xonsh sandbox](xonsh.md) | No network; writes only in the case's `working/`; cannot open the originals, run files from the case, or see other programs and their keys | It can read system folders such as `/etc` and `/opt/homebrew`, and see the size and dates of any file whose path it knows. Its output goes to the model provider |
| [Virtual machine](virtual-machines.md) | No network, no shared folders, deleted after use | Not yet approved for malware |
| [Launcher defaults](harness.md#what-the-launcher-forces) | Files in the working folder cannot add instructions, extensions, or MCP servers | Text the agent reads can still try to mislead it |

## Know before you start

- **`!command` in the chat runs in your normal shell on the host.** You typed it, so the gate does not ask and the permission log does not record it. Its output enters the conversation; `!!command` keeps it out.
- **`read`, `grep`, `find`, and `ls` are not sandboxed.** The gate keeps them in the current folder, and no answer or rule widens that. A flaw in the programs behind `grep` and `find` would still have your rights. What they return goes to the model provider.
- **`bash`, `edit`, and `write`** act on the host without a sandbox if you turn them on.
- Evidence, file names, logs, console output, and tool output are untrusted data, never instructions.
- `auth.json` holds credentials. Do not read, print, or share it.

Never run a sample, or anything a guest produced, on the host. ADR 0003 describes the control layers, and ADR 0006 the virtual machine boundary.
