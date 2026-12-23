# WinDbg as an Aïdi tool: Microsoft's MCP server, debugger transports, and symbols

> Research note for Aïdi. Last reviewed 2026-12-16.
>
> Scope: what Microsoft's WinDbg MCP server (`DbgX.Mcp.Proxy.exe`) is and
> exposes, which transports WinDbg and DbgEng offer and which of them can be
> driven from a macOS host, how symbols work without network access, how
> WinDbg installs unattended, and which open-source servers exist. Feeds
> ADR 0011 (not written yet).
>
> Method: web research of Microsoft Learn, Microsoft's developer blogs, the
> `microsoft/WinDbg-Feedback` and `microsoft/win-dev-skills` repositories,
> the MCP specification, and third-party repositories (read as text through
> the GitHub API). Nothing was downloaded or installed. The `windbg` MCP
> server configured in the author's Claude Code session failed to connect
> during the research, so the tool list below comes from documents and
> third-party logs, not from a live `tools/list` call.

Source tags: **[MS]** Microsoft primary source; **[MS-staff]** a reply from a
Microsoft account (`-msft`) in `microsoft/WinDbg-Feedback`; **[3p]** third
party; **[inference]** reasoning, not stated by a source.

## Executive conclusion

1. **Everything that speaks DbgEng runs on Windows.** WinDbg, cdb, kd,
   dbgsrv, and the MCP proxy are Windows-only, and no Microsoft source
   documents the DbgEng remoting protocol or a non-Windows client. From the
   Mac, Aïdi can only carry a byte stream to a Windows-side process; every
   "transport" choice is a choice of carrier, not of debugger protocol.
2. **Microsoft's MCP server is a stdio process bound to a GUI session.**
   `DbgX.Mcp.Proxy.exe` speaks MCP over stdio only and reaches one running
   WinDbg window through a local per-process named pipe. One client per
   session, no authentication of its own, refused by an elevated WinDbg.
   Running it over SSH is the carrier the author already uses.
3. **Secure Mode is the useful containment, and it costs features.** It
   withholds `open_dump`, `launch_process`, `stop_debugging`, and
   `wait_for_break`, blocks `.shell`, `.create`, `.attach`, `.writemem`,
   `.dump`, and similar engine commands, and forbids HTTP and HTTPS symbol
   servers. It does not sandbox debugger scripts or extensions, and memory
   edit commands (`e*`) are not on its blocked list.
4. **XPIA protection needs MCP sampling, which is deprecated.** WinDbg asks
   the client's model to classify the output of protected operations and
   fails closed when it cannot. Claude Code and Codex do not support
   sampling, and the MCP specification of 2026-07-28 deprecates it.
   Microsoft plans to remove sampling from WinDbg MCP. A native client can
   answer sampling itself or ask the user to disable XPIA.
5. **A headless path exists through cdb.** `cdb.exe` and `kd.exe` ship
   inside the WinDbg package, and MIT-licensed servers such as
   `svnscha/mcp-windbg` drive them as subprocesses. This avoids the GUI, the
   one-client limit, and sampling, but gives up Secure Mode as Microsoft
   configures it and inherits a nonpaged-pool defect fixed only in
   1.2612.1001.0.
6. **Symbols can be offline.** A local SymStore-format directory works with
   Secure Mode (which forbids HTTP symbol servers anyway). Fetching symbols
   from `msdl.microsoft.com` is a network egress that needs approval
   (`AGENTS.md`), and Microsoft's symbol terms forbid sharing or publishing
   them.
7. **WinDbg cannot ship inside an Aïdi image.** Its licence forbids
   redistribution, so the guest installs it itself (`winget install
   Microsoft.WinDbg`) on a machine the user controls.

## 1. What the WinDbg MCP server is

- An MCP server built into WinDbg: an AI client reaches an active WinDbg
  session through a local proxy, `DbgX.Mcp.Proxy.exe`. [MS] (overview)
- First shipped in WinDbg 1.2610.1001.0, announced on 2026-10-06. Later
  builds: 1.2611.4001.0 and 1.2612.1001.0 (release notes updated
  2026-12-02). [MS] (release notes, devblog) Pieces were visible in the data
  model from 1.2601, described as work in progress. [MS-staff] (#354)
- Enabled in the GUI only, as documented: File > Settings > MCP service
  settings > Enable Server; pick a client; Install MCP; start the MCP
  Service (a Privacy and Security Warning that also offers Secure Mode); load
  a target. [MS] (setup) An undocumented `/startmcp` flag starts the service
  at launch; a request to document it is open. [3p] (#425)
- WinDbg is generally available; the MCP pages carry no preview label.
  Supported clients are VS Code with GitHub Copilot and GitHub Copilot CLI;
  Claude Code and Codex are "best effort". [MS] (overview, devblog)
- Organisations can disable it through restricted mode
  (`HKLM\SOFTWARE\Microsoft\WinDbg\EnableRestrictedMode` = 1) or WDAC. [MS]
- Licence: no MCP-specific terms; the WinDbg licence applies (up to ten
  Windows devices linked to a Microsoft account, Windows only, no sharing,
  publishing, or distribution, no working around technical limitations,
  telemetry). [MS] (licence) That it covers the proxy is [inference].

## 2. Transport and session discovery

- Client to proxy: **MCP over stdio only**. Proxy to WinDbg: a local
  per-process named pipe, one per WinDbg session. No HTTP, Streamable HTTP,
  SSE, socket, or remote pipe transport is documented. [MS] (overview,
  release notes)
- The proxy connects automatically when exactly one session exists;
  otherwise the client calls `list_sessions`, then `connect_session` with the
  WinDbg process id. One MCP client per session. [MS] (setup) An abandoned
  connection blocks later clients until the service restarts. [3p]
- An elevated WinDbg refuses the proxy ("Access denied"). [MS] (troubleshoot)
- Documented client configuration: `"type": "stdio"`, the proxy path, no
  arguments. No proxy options are documented. [MS] (troubleshoot) The proxy
  is reached through the app execution alias
  `%LOCALAPPDATA%\Microsoft\WindowsApps\Microsoft.WinDbg_8wekyb3d8bbwe\DbgX.Mcp.Proxy.exe`;
  Settings > Custom > Copy to Clipboard gives the exact path. [MS] [3p]
- SSH is not mentioned by Microsoft. That it works suggests the proxy only
  needs to run as the same non-elevated user as the interactive WinDbg.
  [inference]
- Which MCP protocol version the proxy negotiates is unverified; one
  third-party client uses `2025-06-18`. [3p]

## 3. Tools, prompts, and resources

Microsoft documents three connection tools and four prompts, and says the
server also offers resources without listing them. [MS] A third party
reports 19 tools in the proxy's schema and 15 in a connected Secure Mode
session. [3p] Fifteen are named below; four are unidentified.

| Tool | Purpose | Secure Mode | Risk |
| --- | --- | --- | --- |
| `list_sessions` | WinDbg sessions running the service [MS] | available | read-only |
| `connect_session` | bind to a session by process id [MS] | available | |
| `disconnect_session` | drop the binding [MS] | available | |
| `get_target_state` | target type, dump/live/TTD, run state, architecture [3p] | available | read-only |
| `show_output` | run a debugger command, return its output (`cmd`, `commandDescription`) [3p] | available | **arbitrary debugger commands**; engine Secure Mode blocks `.shell`, `.create`, `.attach`, `.detach`, `.kill`, `.dump`, `.opendump`, `.writemem`, and others [MS]; `e*` memory edits are not listed [inference] |
| `get_output_history` | command and output history [3p] | available | |
| `get_logs` | debugger and MCP logs [3p] | available | may contain target data |
| `new_script`, `set_script_content`, `execute_script` | create and run debugger (JavaScript) scripts [3p] | available [3p] | **runs code in the debugger**; Microsoft says extensions and scripts are untrusted and Secure Mode does not sandbox them [MS] |
| `open_dump` | open a dump [3p] | withheld | file read |
| `launch_process` | start a target [3p] | withheld | process launch |
| `stop_debugging` | end the session [3p] | withheld | |
| `wait_for_break` | wait for the target to stop [3p] | withheld | |
| `request_break` | break into a running target [3p] | probably available [inference] | |

Prompts: `investigate_symbol_loading_issues`, `write_extension`,
`create_graph`, `configure_ttd`. [MS] Without Secure Mode, "commands that
the AI client runs directly are still restricted, but indirect actions
aren't": a breakpoint command runs with full permissions when hit. [MS]

## 4. Security model

- No authentication layer: access control is the local pipe, one client per
  session, and the non-elevated requirement. "The debugger connection
  remains local." AI-initiated actions are logged. [MS]
- Secure Mode is selected by default and cannot be turned off until WinDbg
  restarts. It is "full" only if the service starts before a target is
  loaded; otherwise "partial". [MS] Engine Secure Mode limits symbol servers
  to symsrv and forbids HTTP and HTTPS. [MS] That MCP Secure Mode includes
  this is strongly implied by Microsoft's link, not stated. [inference]
- XPIA (cross-prompt-injection) protection classifies protected output
  through MCP sampling with the client's model; if classification cannot
  run, the operation returns nothing. No external URL is contacted.
  [MS] [MS-staff] With Claude Code or Codex, Microsoft says XPIA must be
  disabled and does not recommend it. [MS] Its `win-dev-skills` README says
  to clear Secure Mode too; a Microsoft responder says only XPIA. [MS]
  [MS-staff] (#401)
- Observed classifier contract: WinDbg sends its own prompt and expects
  `=== FALSE` or `=== TRUE` on the last line; long output is chunked. [3p]

## 5. Debugger transports, and what reaches a Mac

| Transport | Carries | Security | Fit for Aïdi |
| --- | --- | --- | --- |
| MCP stdio through `DbgX.Mcp.Proxy`, carried by SSH | newline-delimited JSON-RPC | SSH supplies it; the proxy has none | works today over guest IP |
| same stdio, carried by a guest channel | as above | the channel's | needs a guest-side relay between the channel and the proxy's stdio [inference]; virtio-serial is ADR 0006's channel for Windows guests |
| same stdio over vsock | as above | | virtio-win's `viosock` includes a vsock-to-TCP bridge [3p]; needs vhost-user-vsock in QEMU on macOS, unverified [3p] |
| debugging server (`-server`, `.server`: npipe, tcp, com, spipe, ssl) | DbgEng remoting, a shared session | password unencrypted on tcp, npipe, com; spipe and ssl encrypt [MS] | client must be a Windows debugger |
| process server (`dbgsrv`) with a smart client (`-premote`) | as above | as above; forgotten servers are attack surface [MS] | client must be Windows; npipe fails in a VM with no NIC at all (open issue) [3p] [MS-staff] (#326) |
| KDNET kernel debugging | UDP, ports 50000-50039 | 256-bit key [MS] | needs a second Windows debugger on a network the target reaches; virtio NICs are not on the verified list, e1000 is [MS] |
| KDCOM serial (`com:pipe`, `com:ipport`) | serial | none | Windows debugger on the far end; an emulated UART, not virtio-serial [inference] |
| EXDI to QEMU's gdbstub | GDB remote protocol over TCP | none | needs no guest cooperation, which suits hostile guests; WinDbg still runs on Windows; macOS hosts undocumented [MS] |

Defects that matter for automated launches: kd and cdb in `-server` mode
could exhaust nonpaged pool when started with no console or with redirected
input at end of file [3p] (#393, #402); 1.2612.1001.0 fixes it, and `-noio`
avoided it earlier. [MS] [3p]

## 6. Symbols without network access

- Symbol path: `srv*cache*store`, `cache*dir`, `.symfix`;
  `_NT_ALT_SYMBOL_PATH` then `_NT_SYMBOL_PATH`, or `-y`; `-sins` ignores the
  variables. Public store: `https://msdl.microsoft.com/download/symbols`.
  [MS]
- Offline route: `SymChk /om manifest` on the isolated machine,
  `SymChk /im manifest /s srv*C:\sym*<server>` on a connected one, carry the
  store back. [MS] SymStore builds local stores. [MS] Microsoft reportedly no
  longer publishes offline symbol packages. [3p, unopened]
- A local `srv*C:\sym` store fits Secure Mode. [inference]
- Terms: symbols may be downloaded and copied internally "solely for
  purposes of performance, security or functional debugging and testing of
  your software as used with Microsoft software"; no sharing or publishing.
  [MS] Whether malware research fits that purpose is a legal reading, not an
  engineering one.

## 7. Installing WinDbg

- `winget install Microsoft.WinDbg`, the Store, or the auto-updating
  `.appinstaller` at `https://aka.ms/windbg/download`. Windows 10 1607 or
  later, or Windows 11; x64 or ARM64. [MS]
- Offline: read the `.appinstaller`'s `MainBundle` URI, fetch the
  `.msixbundle`, `Add-AppxPackage` it. [3p] No Microsoft page documents an
  air-gapped install. [MS]
- The package contains `cdb.exe`, `kd.exe`, and `kdnet.exe`. [3p] [MS]
  Whether it contains `dbgsrv`, `symchk`, and `symstore` is unverified; they
  are in the SDK's "Debugging Tools for Windows". [MS]

## 8. Open-source servers

| Project | Engine | MCP transport | Licence | Notes |
| --- | --- | --- | --- | --- |
| `svnscha/mcp-windbg` (Python) | cdb and kd subprocesses | stdio or Streamable HTTP | MIT | 12 tools: dumps, `-server` remotes, kd sessions, commands, break, logs |
| `glslang/windbg-mcp` (Rust) | DbgEng through bindings | stdio, or HTTP with per-client bearer tokens | MIT | live, kernel, dumps, TTD; redacted JSONL transcripts; elevated for kernel and TTD |
| `memoryforensics1/windbg-mcp` (C#) | DbgEng COM, KDNET, dbgsrv, TTD | unchecked | MIT | 29 tools |
| `kanren3/windbg-mcp` (JS) | cdb and kd, multi-session | unchecked | MIT | |
| `gengstah/windbg-mcp`, `0xeb/windbg-agent`, `binjo/dbgx-mcp`, `tonyredondo/debugger-mcp-server` | various | various | none detected | |

All run on Windows.

## What Aïdi takes

1. **The carrier is Aïdi's, the debugger stays in the guest.** Aïdi runs an
   MCP client on the Mac and reaches a Windows-side MCP server through a
   byte stream: SSH first (the author's working setup), the vmd guest
   channel later. Nothing DbgEng-specific runs on the Mac.
2. **Aïdi exposes its own narrow tools, not the server's.** The model sees
   `windbg_*` tools with strict schemas; the adapter maps them to MCP calls
   and refuses the rest. Script tools and process launch stay off by
   default.
3. **Secure Mode is required.** The adapter checks it through
   `get_target_state` or the withheld tools, and refuses a session that is
   not in full Secure Mode, unless the user overrides it for the session.
4. **XPIA is a policy decision.** Either Aïdi answers sampling requests with
   the session's model (the output already goes to that model) or the user
   disables XPIA. Sampling is deprecated, so the first is temporary.
5. **Symbols come from a local store.** Fetching from
   `msdl.microsoft.com` is an approved egress, once per session, as the user
   chose.
6. **The guest installs WinDbg itself.** Aïdi ships a setup script, never
   the debugger.

## Open questions

1. The four unidentified tools and every parameter schema. A `tools/list`
   call through the working SSH command, with and without a connected Secure
   Mode session, answers both, and whether resources exist.
2. Whether Secure Mode must be cleared for Claude-style clients (Microsoft's
   README and its responder disagree).
3. What replaces sampling for XPIA once Microsoft removes it.
4. Which MCP protocol version the proxy speaks.
5. Whether `/startmcp` with a dump argument yields full Secure Mode, shows
   the warning dialog, or works without an interactive desktop.
6. Whether MCP Secure Mode equals engine `.secure`, symbol restrictions
   included.
7. Whether `execute_script` or `e*` edits can write files or memory under
   Secure Mode.
8. Licence: how the ten-device clause counts disposable VMs; whether a
   client that bypasses the proxy and talks to the pipe directly "works
   around technical limitations"; whether malware research fits the symbol
   terms.
9. macOS host specifics: vhost-user-vsock in QEMU, QEMU's gdbstub under
   HVF for EXDI, Windows guests under Virtualization.framework.

## Sources

Microsoft:

- https://devblogs.microsoft.com/performance-diagnostics/introducing-windbg-mcp-debug-with-natural-language-grounded-in-evidence
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debuggercmds/windbg-mcp-overview
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debuggercmds/set-up-windbg-mcp
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debuggercmds/troubleshoot-windbg-mcp-setup-connection-issues
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debuggercmds/windbg-release-notes
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debuggercmds/windbg-restricted-mode-preview
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debuggercmds/windbg-command-line-preview
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/features-of-secure-mode
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/security-during-remote-debugging
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/activating-a-debugging-server
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/activating-a-process-server
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/remote-debugging-using-windbg
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/kd-command-line-options
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/setting-up-a-network-debugging-connection
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/supported-ethernet-nics-for-network-kernel-debugging-in-windows-11
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/setting-up-qemu-kernel-mode-debugging-using-exdi
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/symbol-path
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/using-a-manifest-file-with-symchk
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/symstore
- https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/debugger-download-tools
- https://learn.microsoft.com/en-us/legal/windows-sdk/windbg-preview---software-license-terms
- https://learn.microsoft.com/en-us/legal/windows-sdk/microsoft-symbol-server-license-terms
- https://github.com/microsoft/win-dev-skills
- https://github.com/microsoft/WinDbg-Feedback/issues (354, 401, 411, 425, 326, 393, 402)

Third party:

- https://modelcontextprotocol.io/specification/2026-07-28/client/sampling
- https://modelcontextprotocol.io/specification/2026-07-28/basic/transports
- https://github.com/norandom/DataWorkStation_Powershell
- https://github.com/CherryHQ/cherry-studio/issues/22596
- https://gist.github.com/awakecoding/43f615e116fae64f721be7a98f8f60cf
- https://github.com/virtio-win/kvm-guest-drivers-windows
- https://github.com/svnscha/mcp-windbg
- https://github.com/glslang/windbg-mcp
- https://github.com/memoryforensics1/windbg-mcp
- https://github.com/kanren3/windbg-mcp
