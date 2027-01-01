# ADR 0010: The permission gate and the VM features are part of the engine

- Status: Accepted
- Date: 2026-12-23
- Amends: ADR 0002 (what belongs in the fork), ADR 0003 (where questions are
  rendered), ADR 0006 (decision 9, where the panel lives)
- Extended by: ADR 0012 (background tasks and `/tasks` in the same panel)

## Context

The permission gate, the xonsh and VM tools, and the VM panel preview were
engine extensions in `packages/pi-extension`. The `aidi` launcher added the
gate with an `--extension` flag, and the engine compiled it from TypeScript
source at every start. An engine started any other way had no gate. The panel
showed synthetic guests.

The engine already ships features of its own (MCP, code mode, tool search) as
modules compiled into its bundle. Most of them can be switched off by a
setting or by `--no-extensions`, which is wrong for a permission gate.

The user decided on 2026-12-23 that these features should be native, and that
the panel should show real images and guests.

## Decision

1. **They are engine modules** in
   `engine/aidi/packages/forensic-agent/src/extensions/aidi/`, compiled into
   the bundle. `packages/pi-extension` is removed.
2. **They always load.** They are listed in `requiredExtensions`, which no
   setting, `--no-extensions`, or other extension can leave out. If they fail
   to load, the session does not start.
3. **The launcher checks for the gate.** It passes `--permission-gate`. An
   engine build without the gate does not know the flag and exits, so an old
   bundle cannot start an ungated session.
4. **Domain logic stays outside.** Policy evaluation stays in
   `packages/core`; guests, golden images, and the xonsh sandbox stay in
   `packages/tool-adapters`. Both remain usable without a model or a terminal.
   The engine may import these two packages and no other root package, and
   neither may import the engine. The bundle leaves them external: they
   resolve from the repository root, and must be built before the engine runs.
5. **One panel over real state.** `/vms` opens it for the user. The `vm_panel`
   tool shows it for the agent without taking the keyboard. It lists every
   recipe and baked image and this session's guests, including orphaned ones,
   from `GuestSession`, and keeps no state of its own.
6. **The same rules for user and agent.** Starting and stopping from the panel
   takes a confirmation, obeys deny rules, and writes the same permission
   audit record, with the user as actor. `vm_list`, `vm_log`, and `vm_panel`
   only observe and are allowed by default.

## Consequences

- A bare engine start is gated too, including `scripts/aidi-dev.zsh`.
- The engine depends on two packages outside its own workspace. It is not
  publishable on its own, which Aïdi does not plan.
- Upstream merges touch two shared engine files (`main.ts` and
  `extensions/index.ts`); everything else is in Aïdi's own folder.
- Tool selection is unchanged: the tools stay inactive until a tool list names
  them, and the launcher's default loadout does.

## Alternatives considered

### Keep them as extensions

Rejected. The gate then depends on how the engine is started.

### Move the domain packages into the engine

Rejected, as in ADR 0002: the agent runtime must not become the evidence
system of record, and the case CLI uses these packages without an engine.

## Security and forensic impact

The gate can no longer be left out by a flag, a setting, or a stale build. It
is still intent policy, not a sandbox (ADR 0003): the adapters and the guest
boundary remain the enforcement.
