# Sessions

A session is a saved conversation. It is a JSONL file in `~/.aidi/agent/sessions/`, in a subfolder named after the working folder. It is conversation history, not a forensic record: use the case commands for evidence and findings.

```text
aidi -c                       # continue the latest session in this folder
aidi -r                       # choose a session
aidi --session <path or id>
aidi --no-session             # do not save
```

Entries form a tree, so `/tree` can return to an earlier point without losing the later branch.

## Slash commands

| Command | Does |
|---|---|
| `/new`, `/resume`, `/quit` | Start, open, or leave a session |
| `/tree`, `/fork`, `/clone` | Move between branches or copy the session |
| `/name`, `/session` | Name the session or show its details |
| `/compact` | Summarize older messages to free context |
| `/copy` | Copy the last reply |
| `/export`, `/import`, `/share` | Move a session out or in |
| `/model`, `/scoped-models`, `/thinking` | Choose models and thinking level |
| `/login`, `/logout` | Manage [provider](providers.md) credentials |
| `/vms` | Open the [VM panel](virtual-machines.md) |
| `/report` | Open the newest [report](reports.md) of this case |
| `/tasks` | Open the panel on [background tasks](background-tasks.md) and VMs |
| `/settings`, `/hotkeys`, `/trust`, `/reload` | Settings, keys, project trust, reload resources |

## Share

`/share` uploads the session as a **secret** GitHub gist through the `gh` command and prints its link. Secret gists are unlisted, but anyone with the link can read them. Never share a session that contains confidential evidence.

A viewer link is printed only when `AIDI_SHARE_VIEWER_URL` is set. Aïdi has no hosted viewer. `/export` keeps the file on this Mac.
