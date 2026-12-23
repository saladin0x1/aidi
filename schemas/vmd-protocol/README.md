# aidi-vmd protocol

The contract between the Aïdi harness and the `aidi-vmd` helper (ADR 0006): JSON-RPC 2.0, one message per line, over the helper's standard input and output.

| File | Protocol |
| --- | --- |
| `v1.json` | `aidi-vmd/1`: `vmd.hello`, `vmd.capabilities`, `vm.create`, `vm.start`, `vm.stop`, `vm.destroy`, `vm.status`, and the `vm.event` notification |

Rules:

- The protocol name carries the major version. Adding a method or an optional reply member within a major version requires both sides to be updated together; removing or changing a member requires a new major version and file.
- Both sides reject unknown members, so schema and code must change in the same commit.
- The Swift helper (`apps/vmd`) and the TypeScript client (`packages/tool-adapters/src/vmd.ts`) implement this schema by hand; neither generates code from it.
- The helper numbers events from 1 in each session. The client ends the session if a number is skipped.
