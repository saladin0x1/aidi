# ADR 0001: Extend Pi before forking it

- Status: Superseded by [ADR 0002](0002-controlled-engine-fork.md)
- Date: 2026-12-09

## Context

Aïdi needs an agent loop, model/provider support, sessions, tools, terminal UI, reusable instructions, and extensibility. Pi already exposes these capabilities through extensions, packages, RPC, and a TypeScript SDK.

Maintaining a source fork would increase merge work, security review scope, release complexity, and coupling to Pi internals.

## Decision

Aïdi will initially:

- use `@earendil-works/pi-coding-agent` as a dependency;
- implement forensic tools and policy as a Pi extension;
- use the SDK for a branded `aidi` executable when required;
- keep forensic domain packages independent of Pi;
- use only documented public Pi exports.

A source fork requires a new ADR identifying the missing public capability and why extension, SDK, RPC, or an upstream change is insufficient.

## Consequences

### Positive

- Smaller maintenance surface.
- Faster adoption of Pi fixes.
- Clear separation between agent orchestration and forensic records.
- Aïdi components remain testable without a model or terminal UI.

### Negative

- Some UI or lifecycle behavior may be constrained by Pi's public API.
- A branded host still needs compatibility testing across Pi updates.
- Security enforcement cannot rely solely on Pi hooks and must also exist at execution boundaries.

## Alternatives considered

- **Immediate fork:** rejected because no fork-only requirement has been demonstrated.
- **Pi package only:** useful for early prototypes, but a dedicated SDK host may be needed for case storage, policy, and branding.
- **Independent harness:** rejected because it would duplicate mature agent/runtime functionality without improving forensic integrity.

## Forensic and security impact

Pi extensions run with the host process permissions and do not create isolation. Aïdi must enforce read-only evidence handling, scoped writes, process controls, audit recording, and optional container/VM isolation independently of Pi.
