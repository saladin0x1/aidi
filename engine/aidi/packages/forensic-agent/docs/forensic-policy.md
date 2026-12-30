# Forensic Policy

## Evidence rules

- Evidence is never modified or executed. It is hashed with SHA-256 before anything else, and tools read a frozen copy. See [Cases](cases.md).
- Derived files go in the case's `working/` folder, never beside the source.
- An observation is not a finding. A finding cites the evidence and tool runs that support it.
- A tool that returns nothing does not prove that nothing was there.
- Failures, truncation, and skipped items are reported.

`aidi case` creates and updates case records; run `aidi case` without a command for its usage. The answer of every tool that looks at the case is saved there as a tool run; see [Reports](reports.md). The permission log below is not a case audit log, and starting or stopping a VM is not yet recorded as a case tool run.

## Permission gate

The gate is part of the engine. No flag, setting, or extension turns it off. It checks every tool call the agent makes, including calls made inside a [code mode](codemode.md) script, and answers allow, ask, or deny.

Without saved rules:

- **Allowed:** `read`, `grep`, `find`, and `ls` in the current folder; `score_file`, `ida_reference`, `ida_close`, `finding_add`, `report_write`, `task_list`, `task_output`, `task_stop`, `vm_list`, `vm_log`, `vm_panel`.
- **Asks:** everything else, including `vm_start` and `vm_stop`. `xonsh` is decided from its parsed command; see [xonsh](xonsh.md).
- **Refuses:** `read`, `grep`, and `xonsh` on the files of a folder that is not a case. `read`, `grep`, `find`, and `ls` anywhere outside the current folder, whatever a rule says. A call that would register a lot of evidence asks, even when a rule allows the tool.

A question can be answered "once", "for this session" (that exact request only, kept in memory), or "no", with an optional reason for the agent. Cancelling means no.

## Saved rules

Rules live in `~/.aidi/agent/permissions.json`:

```json
{
	"schemaVersion": 1,
	"rules": [
		{ "tool": "vm_start", "pattern": "ubuntu-24.04", "effect": "allow" },
		{ "tool": "read", "pattern": "/private/*", "effect": "deny" }
	]
}
```

- `effect` is `allow`, `ask`, or `deny`. Deny rules are checked first, then ask, then allow.
- `pattern` is compared with the command, the path, the task id, or, for VM tools, the image or VM name. A trailing `*` matches any ending, and `*` alone matches every call to the tool.
- An `ask` rule asks every time and offers no session approval.
- An invalid file is ignored with a warning, and the defaults above apply.

Paths and commands are matched as written; symlinks and `..` are not resolved. Rules are a convenience, not containment. See [Security](security.md).

## Permission log

Each decision is added to `~/.aidi/agent/permission-audit.jsonl` with a hash of the request, not the command or path itself. The file is append-only by convention and is not tamper-evident.
