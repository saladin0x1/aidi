# ADR 0004: A parse-once, sandboxed xonsh shell

- Status: Accepted, amended (on by default; profile tightened 2026-12-29)
- Date: 2026-12-10
- Updated by: ADR 0010 (the tool and the gate are part of the engine; the
  default loadout now also names the VM tools), ADR 0012 (background runs),
  ADR 0009 (the case lives outside the folder, and commands start among the
  frozen copies)

## Context

Aïdi started every agent session with only the read-only built-ins
(`read,grep,find,ls`). Guest-control tools do not exist yet, and typed
forensic adapters are still few. Meanwhile, quick command-line inspection of
case material (`file`, `strings`, `shasum`, `plutil`, `xxd`, pipelines of
them) is useful during an investigation and too varied to wrap one adapter at
a time.

The inherited engine has a `bash` tool, but it is an unrestricted host shell,
and ADR 0003 records why command-text classification cannot be trusted:
aliases, interpreters, expansion, and a parser that disagrees with the shell
that runs the text all defeat it.

xonsh is a Python-based shell. Its parser turns a command line into a Python
AST in which every subprocess invocation is an explicit call with an argument
list. That makes two things possible that bash does not offer: the structure
of what will run can be inspected from the same parse that executes it, and
the exact approved tree can be compiled and run without re-parsing the text.

This change gives the agent a host-side shell, which the mission statement
otherwise rules out ("not given a shell on the host"). It is accepted only in
the narrow form below.

## Decision

Aïdi adds a `xonsh` tool with these properties.

1. **On by default in `aidi`, never by registration.** The permission gate
   registers the tool with `defaultActive: false`, so loading the extension
   does not activate it. The `aidi` launcher names it in its default loadout
   (`read,grep,find,ls,xonsh`); `aidi --tools -xonsh` or an explicit list
   without it leaves it out. The first version of this ADR made the tool
   opt-in; the user chose to include it by default on 2026-12-10.
2. **Parse once, run that parse.** Each call starts one fresh runner process
   (`packages/tool-adapters/runtime/xonsh_runner.py`). The runner loads xonsh
   without rc files, without a `Shell` object, without `.xsh` import hooks,
   and non-interactively. It parses the command with a fixed context
   (Python builtins only), reports the structure, waits for a go/no-go, and
   then compiles and executes exactly the tree it reported. Standard input is
   `/dev/null`. Nothing persists between calls (no `cd`, no variables).
3. **Structural intent policy.** `packages/core/src/shell.ts` decides from the
   parsed structure, not from the text:
   - deny rules are checked against every command's literal argument prefix,
     matching the program by basename, so a denial cannot be dodged with a
     path or appended dynamic arguments;
   - Python statements, nested commands (`$(...)`), redirects, dynamic or
     computed arguments, computed program names, interpreters and wrappers
     (shells, `python*`, `perl`, `osascript`, `env`, `sudo`, `xargs`, ...),
     and `find -exec/-execdir/-ok/-okdir/-delete` always ask;
   - ask rules then ask;
   - allow rules cover a command only when it is fully literal and the
     program name matches exactly;
   - everything else asks; a command that does not parse is denied.

   The prompt shows the raw command, one line per program or Python
   statement, and each reason for asking.
4. **Approval is bound to the run.** The gate hands the approved runner to the
   tool under the tool call id. The tool executes only an approved run, only
   for the identical command, within 120 seconds; any other call is refused.
5. **Containment.** The runner executes under `/usr/bin/sandbox-exec` with a
   deny-by-default Seatbelt profile whose paths are passed as `-D`
   parameters, never interpolated:
   - no network access of any kind;
   - reads limited to system roots (`/System`, `/usr`, `/bin`, `/sbin`,
     `/opt/homebrew`, Command Line Tools, `/private/etc`, a few harmless
     devices, and a few others), xonsh's Python environment, the case folder, and each
     registered evidence file by literal path;
   - writes only under the case's `working/` folder (plus `/dev/null`);
   - no view of other programs: not their arguments, environment, or files,
     not the process list, and no shared memory with them;
   - no execution of anything inside the case folder or of any evidence file;
   - a fixed `PATH`, `HOME` and `TMPDIR` inside `working/`, and no provider
     credentials or other inherited environment;
   - the working directory is the case folder, and calls outside a case
     folder (no `case.json`) are refused.
6. **Limits.** Timeout 1 to 600 seconds (default 120), output kept as the last
   50 KiB with an explicit truncation note, and abort or timeout kills
   everything the command started. So does the end of the command.
7. **Discovery, not installation.** Aïdi does not install xonsh. It uses
   `AIDI_XONSH_PYTHON` or the interpreter on the `#!` line of `xonsh` on
   `PATH`, and refuses a Python environment rooted at `/`, at `HOME`, or at an
   ancestor of `HOME`, because that root becomes readable inside the sandbox.

### Amendment, 2026-12-29: `(deny default)` does not deny everything

A model that was asked to break out read the environment of the `aidi` process
with `sysctl kern.procargs2`, where a provider key can be. The profile had no
rule that allowed this. Seatbelt lets it through unless `process-info*` is
denied by name, even under `(deny default)`. Looking for more of the same kind
found three other gaps. The profile now:

- denies `process-info*` except for the command's own processes;
- denies `ipc-sysv*` (shared memory) and `iokit-get-properties` (the hardware
  registry, with the Mac's serial number), which `(deny default)` also misses;
- lists the kernel values a command may read, instead of allowing all;
- lists the devices a command may read, instead of all of `/dev`, which held
  the user's open terminals.

The same model then left a process running after its command had ended. Aïdi
stopped nothing when a command ended by itself. At the time limit it killed only
the process group, which a process can leave with a session of its own. Every
run now has a tag in its sandbox, which a process cannot take off. A watcher
outside the sandbox, one per run, kills whatever carries the tag when the run
ends or Aïdi dies. It uses `sandbox_check`, which Apple does not document. So it
first has to recognise the run, and if it cannot, the command does not start.
Rejected: following child processes (they can lose their parent), a mark in the
environment (they can clear it), and scanning for names (they can change them).

Every rule in the profile now has a marker with its reason, and
[`xonsh-sandbox-testing.md`](../research/xonsh-sandbox-testing.md) records how
each one is tested. A closed profile is a claim to test, not to read.

## Consequences

- **Every default session has the shell.** With no allow rules, every
  command still asks; allow rules are the user's choice. Outside a case
  folder every call is refused, so a default session started elsewhere
  cannot use it.
- **The sandbox is the enforcement, not the prompt.** Consistent with
  ADR 0003, the structural policy captures intent, while the Seatbelt profile
  bounds what an approved command can do. Verified behaviour on macOS 15 with
  xonsh 0.25.0: a live `127.0.0.1` listener received no connection; reading an
  unregistered file outside the case failed; writing outside `working/`
  failed; executing a file dropped in `working/` failed.
- **Interpretation is not blocked.** The profile refuses direct execution of
  case files, but an approved interpreter (`python3 script.py`, a Python
  statement, `sh file`) can still interpret their contents inside the
  sandbox. This is why interpreters and Python always ask. Approving the
  interpretation of guest-produced code is still running a sample on the
  host, inside the sandbox; samples belong in guests.
- **What stays visible to the shell.** Approved commands can read the whole
  case folder, including `case.json` and `audit/`, system configuration under
  `/private/etc`, and installed tools. They can modify or delete anything in
  `working/`.
- **Runs are not yet case tool runs.** The permission audit records a request
  fingerprint and decision metadata only. Recording each xonsh execution as a
  tool run in the case ledger (version, arguments with redaction, timing,
  exit status, truncation), as `AGENTS.md` requires, is a follow-up.
- **macOS only.** `sandbox-exec` is marked deprecated in its manual page but
  is still shipped and used by other agent tools. If it disappears or fails,
  the run fails; nothing falls back to an unsandboxed shell.
- **Statelessness costs convenience.** Every call starts from the case folder
  with a clean environment.
- **Long-term direction is unchanged.** Typed adapters remain the interface
  for material forensic tools, and guest-control tools remain the place for
  dynamic analysis. When guest control exists, revisit whether the host-side
  shell is still needed or should move into a guest.

## Alternatives considered

### Enable the engine's `bash` tool behind text guards

Rejected. ADR 0003 already establishes that text matching is a heuristic, and
a bash tool has no containment.

### Parse bash separately and run the text in bash

Rejected. A separate parser and the shell that executes the text can disagree
about expansion and quoting, so the approved structure need not be what runs.
The xonsh runner executes its own parse tree.

### A persistent interactive xonsh session

Rejected. Carried-over state (working directory, variables, aliases,
functions) makes a command's effect depend on earlier calls, which weakens the
link between what the user approved and what runs.

### Run the shell inside a guest VM

Preferred eventually, not possible yet: VM orchestration is not implemented.

### Typed adapters only

Remains the direction for forensic tools with normalized output. It does not
cover ad hoc inspection in the meantime.

## Security and forensic impact

The tool widens the agent's host surface from read-only built-ins to
arbitrary sandboxed programs in every default session, behind a per-command
prompt unless the user adds allow rules. The containment
keeps provider credentials, the user's home directory, Aïdi's agent directory,
and the network out of reach, and keeps writes away from evidence and case
records. Original evidence stays read-only at the operating-system layer, not
merely by convention. Interpretation of guest-produced content and the
missing tool-run records are explicit, documented gaps rather than implied
guarantees.
