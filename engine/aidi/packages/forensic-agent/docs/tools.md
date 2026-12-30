# Tools

`aidi` starts with these tools:

| Tool | Does | Default decision |
|---|---|---|
| `read`, `grep`, `find`, `ls` | Read files on the host; `read` and `grep` get [frozen copies](cases.md#evidence) of case files | allow in the current folder, refused elsewhere |
| `xonsh` | Runs a [sandboxed shell command](xonsh.md) on the [case](cases.md) | from the parsed command |
| `task_list` | Lists this conversation's [background tasks](background-tasks.md) | allow |
| `task_output` | Reads a task's output | allow |
| `task_stop` | Stops a task | allow |
| `vm_list` | Lists images and this session's VMs | allow |
| `vm_start` | Boots a disposable VM | ask |
| `vm_log` | Reads a VM's console | allow |
| `vm_stop` | Shuts down and deletes a VM | ask |
| `vm_panel` | Shows or hides the VM panel for the user | allow |

The VM tools are described in [Virtual machines](virtual-machines.md).

## Change the list

```text
aidi --tools read,ls          # exactly these
aidi --tools -xonsh           # the default list without xonsh
aidi --tools +codemode        # the default list plus code mode
aidi --no-tools               # none
```

Turning a tool on does not approve it. The [permission gate](forensic-policy.md) still decides each call.

## Tools that are off

- `bash`, `edit`, and `write` act directly on the host without a sandbox. Prefer `xonsh`.
- `codemode` runs scripts that call other tools. See [Code mode](codemode.md).
- `tool_search` loads tool declarations on demand; it is mainly useful with many [MCP](mcp.md) tools.
