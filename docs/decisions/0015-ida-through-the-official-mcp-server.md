# ADR 0015: IDA through the official MCP server

- Status: Accepted
- Date: 2026-12-30

## Context

IDA Pro is the standard tool for taking programs apart. Hex-Rays publishes an
official MCP server for it under the MIT License. Its main tool runs any Python
the model writes, with all rights of the user, while IDA holds a hostile file
whose strings the model reads. Unprotected, that breaks ADRs 0003 and 0004.

## Decision

1. **Linked, not copied.** `third_party/ida-mcp` is a git submodule pinned to a
   release. IDA and its license belong to the user and are never included.
2. **The same sandbox as the shell** (S1 to S16, ADR 0004) around the server and
   IDA: no access to the user's files, writing only in the case's `working/`. One
   exception: both talk over this Mac's loopback address.
3. **A copy of the frozen file.** IDA writes its database next to the file it
   opens. The copy is checked against the frozen file each time.
4. **Four tools.** `ida_open`, `ida_python`, `ida_reference`, and `ida_close`. One
   file is open at a time, so the server's `list_databases` is not needed, and
   closing saves, so neither is `save_database`.
5. **Opening and every piece of Python ask the user.** The question shows the
   code. Results are marked as untrusted, and each run is recorded in the case.
6. **The internet is a separate yes.** Some licenses have only a cloud
   decompiler, which sends the code of functions to Hex-Rays. Aïdi starts IDA
   without the internet. `decompiler: true` starts it with HTTPS, after a question
   that says what leaves the Mac.
7. **Its own IDA folder** in the case, so the user's plugins do not load and
   their open databases stay out of reach. It holds a copy of IDA's settings,
   where the owner's acceptance of the terms is recorded, and a link to the
   license.
8. **Another server copy** can be named as `serverDir` in `~/.aidi/ida.json`.

## Consequences

- Measured on 2026-12-30 with IDA Classroom 9.5: from Python inside IDA, the
  internet, the home folder, SSH keys, Aïdi's keys, writing to Downloads, and
  opening an app were blocked. Disassembly worked offline. The decompiler worked
  only with HTTPS and connected to a server with a Hex-Rays certificate.
- macOS cannot limit HTTPS to one server. After a yes to the decompiler, Python
  in IDA can send the case and the license to any server until IDA is closed.
- Python in IDA can always read the license, which holds the owner's name and
  email, and reach services on this Mac's loopback address.
- The linked server needs its Python environment before it can be used. That
  setup is not automated yet (B26).

## Alternatives considered

- **The engine's MCP client with a configuration file.** Rejected: it would start
  the server without a sandbox and give it original paths.
- **The decompiler always on.** Rejected: it sends evidence away unasked.
- **Only fixed questions to IDA.** Safer, but it gives up most of what IDA can do.
  The sandbox makes free Python acceptable.
