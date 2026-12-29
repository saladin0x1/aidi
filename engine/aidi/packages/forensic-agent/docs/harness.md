# Harness

The macOS host is the controller: it runs the agent, the case store, and the logs. Investigations belong in disposable guests. The host is never the subject of analysis, and nothing a guest produced is run on it.

## Parts

- **`aidi`** is the launcher. `aidi case …` shows and scripts [cases](cases.md), `aidi vm …` manages virtual machines and images, and anything else starts the engine.
- **The engine** (this package) runs the agent loop, providers, sessions, and terminal interface. It is the Pi-derived part.
- **`aidi-vmd`** is a separate Swift program, and the only part that runs virtual machines. See [Virtual machines](virtual-machines.md).
- **`@aidi/core`** and **`@aidi/tool-adapters`** hold case records, policy, and tool wrappers. They do not depend on the engine.

## What the launcher forces

Every agent session started with `aidi` gets these flags:

| Flag | Effect |
|---|---|
| `--permission-gate` | An engine built without the gate refuses to start |
| `--tools …` | The [default tools](tools.md), unless you give your own list |
| `--no-context-files` | `AGENTS.md` and `CLAUDE.md` in the working folder are not loaded, because that folder may hold hostile evidence |
| `--no-extensions` | No extension discovery; `--extension <path>` still loads one you name |
| `--no-mcp` | No MCP servers |
| `--offline` | No startup downloads or update checks; calls to the model provider still work |

`aidi --help` lists all options. Starting the engine directly, without the launcher, does not add these flags; the gate loads anyway because it is built in.

## Names in Pi and Aïdi

The fork started from Pi commit `b4eb35b`. Most of Pi's internals still apply once names are translated:

| Pi | Aïdi |
|---|---|
| `pi` command | `aidi` |
| `~/.pi/agent` | `~/.aidi/agent` |
| `.pi/` in a project | `.aidi/` |
| `PI_CODING_AGENT_DIR` | `AIDI_CODING_AGENT_DIR` |
| `PI_CODING_AGENT_SESSION_DIR` | `AIDI_CODING_AGENT_SESSION_DIR` |
| `PI_OFFLINE` | `AIDI_OFFLINE` |
| `packages/coding-agent` | `packages/forensic-agent` |
| `@earendil-works/pi-*` packages | `@aidi/*` |

Extension code still names its API object `pi`, and a few internal identifiers keep a `pi` prefix.

Aïdi never reads, copies, or changes an existing Pi installation, including its credentials. It also has no Pi services: no pi.dev model catalog, no hosted session viewer, and no Radius.
