# Security

Aïdi is built to handle hostile input, so flaws in its containment matter.

## Reporting a vulnerability

Please report vulnerabilities privately, not in a public issue:

- through GitHub's private vulnerability reporting: the repository's Security
  tab, then "Report a vulnerability"; or
- by email to <0x1@saladin.su>.

Say what you did, what happened, and which commit and macOS version you used.
Never send malware or real case data.

## What counts

A way past any of these is a vulnerability:

- the [xonsh sandbox](docs/research/xonsh-sandbox-testing.md): network access,
  reading or writing outside the case, or reading another program's secrets;
- the boundary between a guest virtual machine and the Mac;
- the permission gate: a tool call that runs without the approval it needs;
- the frozen evidence copies: a tool that changes evidence.

Known limits are listed in
[`engine/aidi/packages/forensic-agent/docs/security.md`](engine/aidi/packages/forensic-agent/docs/security.md).
