# xonsh

`xonsh` runs one [xonsh](https://xon.sh) command, which can mix shell and Python. It is on by default and needs xonsh installed on the Mac.

- It works only when the session's folder is a [case](cases.md).
- It starts among the frozen copies of the folder's files, under their original names. It cannot open the originals, so use relative paths.
- Each call is a new process, so variables and `cd` do not carry over.
- macOS's `sandbox-exec` blocks the network. A command can write only in the case's `working/` folder, and read only the case and system and tool folders.
- No file of the case can be executed.
- A command cannot see other programs, their arguments, or their environment, and cannot open your terminals.
- A call stops after 120 seconds by default; `timeout` can raise that to 600. For longer work, use a [background task](background-tasks.md).
- Nothing keeps running after a call: whatever the command left behind is stopped, and the result says so.
- Output is limited to the last 50 KiB, and truncation is reported.

## Linux programs

macOS has no `readelf`. The agent reads ELF files in Python with [pyelftools](https://github.com/eliben/pyelftools) instead: header, sections, symbols, and debug data. It is plain Python, so it works the same on Intel and Apple silicon, inside the same sandbox.

Aïdi does not install it. Add it to the Python that xonsh runs on:

```text
"$(head -1 "$(which xonsh)" | cut -c3-)" -m pip install pyelftools
```

Like all Python code, it asks before it runs. Without it, the agent uses `rabin2`, `nm`, or `objdump`.

## Approval

The command is parsed first, and the gate decides from what the parser found rather than from the text. Only the exact parsed command that was approved can run. The question shows each program and Python statement. A command that does not parse is refused. Python code, interpreters, and programs chosen at run time always ask.

Use `aidi --tools -xonsh` to turn the tool off. The design is recorded in ADR 0004, and how the sandbox is tested in `docs/research/xonsh-sandbox-testing.md` in the repository.
