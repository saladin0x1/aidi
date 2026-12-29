# Configuration

## Agent directory

Aïdi's user files are in `~/.aidi/agent/`. Change the location with `--agent-dir <dir>` or `AIDI_CODING_AGENT_DIR`.

| File | Holds |
|---|---|
| `settings.json` | Settings; `/settings` edits the common ones |
| `auth.json` | Provider credentials. Never print or share it |
| `models.json` | Added or changed [models](models.md) |
| `models-store.json` | Model lists fetched from providers |
| `mcp.json` | [MCP servers](mcp.md) |
| `permissions.json` | [Saved permission rules](forensic-policy.md#saved-rules) |
| `permission-audit.jsonl` | Permission decisions |
| `sessions/` | [Saved conversations](sessions.md) |
| `themes/` | Your own themes |

Cases, golden images, and VM run folders are beside it, in `~/.aidi/cases/`, `~/.aidi/images/`, and `~/.aidi/runs/`.

## Project directory

A project can have its own `.aidi/` folder. Its settings and resources load only if you trust the folder, with `/trust` or `--approve`. Do not trust a folder that holds evidence.

## Environment variables

| Variable | Does |
|---|---|
| `AIDI_CODING_AGENT_DIR` | Moves the agent directory |
| `AIDI_CODING_AGENT_SESSION_DIR` | Moves saved sessions |
| `AIDI_OFFLINE` | `1` turns off startup network use |
| `AIDI_SHARE_VIEWER_URL` | Base address of a viewer for [shared sessions](sessions.md#share) |

[Providers](providers.md) lists the API key variables.
