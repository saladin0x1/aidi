# @aidi/forensic-agent

The Aïdi engine: agent loop integration, providers, sessions, tools, extensions, and the terminal interface. It is a controlled fork of the [Pi](https://github.com/earendil-works/pi) coding agent (MIT, from commit `b4eb35b`), changed for macOS forensics that work through disposable virtual machines.

Always built in: the permission gate, the xonsh and `vm_*` tools, and the `/vms` panel (`src/extensions/aidi/`, ADR 0010).

- Documentation: [`docs/index.md`](docs/index.md)
- Executable: `aidi`, normally started through the launcher in the repository's `apps/cli/`
- User files: `~/.aidi/agent/`

From the engine root, `npm run build` builds it and `npm run check` checks it. In this folder, `npm test` runs the tests, and `npm run generate:references` rewrites `docs/models-configuration.md` after a change to the `models.json` schema.
