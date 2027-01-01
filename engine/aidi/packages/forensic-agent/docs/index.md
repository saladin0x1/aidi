# Aïdi Documentation

Aïdi is a macOS harness for LLM-assisted forensics that works by controlling disposable virtual machines. Its runtime is a controlled fork of [Pi](https://github.com/earendil-works/pi). Read the page for your topic; when a page and general knowledge of Pi disagree, the page is right.

| Topic | Page |
|---|---|
| What the harness is, how it starts, and Pi-to-Aïdi names | [Harness](harness.md) |
| The folder as a case, and how evidence is kept | [Cases](cases.md) |
| Permission gate, approvals, and forensic rules | [Forensic policy](forensic-policy.md) |
| Tools the agent has, and how to change them | [Tools](tools.md) |
| Virtual machines and the `/vms` panel | [Virtual machines](virtual-machines.md) |
| The sandboxed xonsh shell | [xonsh](xonsh.md) |
| Findings, the PDF report, and `/report` | [Reports](reports.md) |
| Long commands, their notes, and the `/tasks` panel | [Background tasks](background-tasks.md) |
| Files, settings, and environment variables | [Configuration](configuration.md) |
| Saved conversations, slash commands, and sharing | [Sessions](sessions.md) |
| Enabled providers and sign-in | [Providers](providers.md) |
| Choosing and adding models | [Models](models.md) |
| Every `models.json` field | [Models configuration](models-configuration.md) |
| Extensions | [Extensions](extensions.md) |
| Models that route to other models | [Virtual models](virtual-models.md) |
| MCP servers | [MCP](mcp.md) |
| Scripts that call tools | [Code mode](codemode.md) |
| What protects the host, and what does not | [Security](security.md) |

In a source checkout, the repository root also has `AGENTS.md` (project rules), `docs/architecture.md`, `docs/planning/decisions/` (decision records, cited here as ADRs), and `docs/planning/backlog.md` (known gaps).
