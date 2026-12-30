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

## Reading programs

The agent reads programs in Python, inside the same sandbox, and never runs them:

| Files | Package | What it gives |
| --- | --- | --- |
| Linux (ELF) | [pyelftools](https://github.com/eliben/pyelftools) | header, sections, symbols, debug data |
| Windows (`.exe`, `.dll`) | [pefile](https://github.com/erocarrera/pefile) | headers, sections, imports, resources, imphash |

Both are plain Python, so they are the same on Intel and Apple silicon. Aïdi does not install them. Add them to the Python that xonsh runs on:

```text
"$(head -1 "$(which xonsh)" | cut -c3-)" -m pip install pyelftools pefile
```

Like all Python code, they ask before they run. Without them, the agent uses `rabin2` or `objdump`.

If `upx` is installed, the agent can unpack a file packed with it. The unpacked copy goes to the case's `working/` folder, and the original stays as it was.

`score_file` knows only Linux programs, so a Windows program gets no score.

## Approval

The command is parsed first, and the gate decides from what the parser found rather than from the text. Only the exact parsed command that was approved can run. The question shows each program and Python statement. A command that does not parse is refused. Python code, interpreters, and programs chosen at run time always ask.

Use `aidi --tools -xonsh` to turn the tool off. The design is recorded in ADR 0004, and how the sandbox is tested in `docs/research/xonsh-sandbox-testing.md` in the repository.
