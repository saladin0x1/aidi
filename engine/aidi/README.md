# Aïdi Engine

Aïdi is a macOS-only agent harness for digital forensics: static and dynamic artifact analysis.

It provides a terminal interface, agent loop, configurable inference providers, replaceable forensic system prompts, selectable toolsets, sessions, and extension hooks. The permission gate, the VM tools, and the VM panel are built in. Evidence-handling policy, guests, and forensic adapters are developed in the parent Aïdi project, which must be built first.

## Requirements

- macOS
- Node.js 22.19 or newer
- npm

## Development

```text
npm install --ignore-scripts
npm run check
npm run build
./aidi-dev.sh --no-env --agent-dir /path/to/fresh/agent-dir
```

The executable name is `aidi`, its configuration directory is `.aidi`, and its environment variables use the `AIDI_` prefix.

## Repository packages

- `@aidi/forensic-agent`
- `@aidi/agent-core`
- `@aidi/ai`
- `@aidi/tui`
- `@aidi/codemode`
- `@aidi/mcp`
- `@aidi/schema`
- `@aidi/telemetry`

## Scope

This repository intentionally excludes CI/CD, release publishing, non-macOS packaging, hosted product services, and unrelated applications.

## Attribution

Aïdi contains modified MIT-licensed code originally developed for Pi. See `LICENSE` and `NOTICE.md`.
