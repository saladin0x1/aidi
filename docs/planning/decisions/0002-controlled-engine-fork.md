# ADR 0002: Maintain a controlled Pi-derived engine fork

- Status: Accepted
- Date: 2026-12-09
- Amended by: ADR 0010 (the permission gate and VM features are engine modules; `packages/pi-extension` is gone)
- Supersedes: [ADR 0001](0001-extension-first.md)

## Context

ADR 0001 selected an extension-first architecture in which Aïdi would consume `@earendil-works/pi-coding-agent` as an external dependency. Implementation demonstrated that Aïdi requires control over behavior spread across the runtime, terminal UI, provider integration, configuration, sessions, startup, commands, and product identity.

The implemented engine is a source fork derived from the MIT-licensed Pi project at upstream commit `b4eb35b`. It lives under `engine/aidi/`, uses Aïdi package names, and contains intentional behavioral changes including independent branding, configuration isolation, a forensic system prompt, a reduced command surface, and removal of unrelated setup and update behavior.

Continuing to describe the project as extension-only would conceal its actual maintenance and security responsibilities.

## Decision

Aïdi will maintain a controlled Pi-derived engine fork under `engine/aidi/`.

- The engine fork owns the agent loop, provider integration, sessions, terminal UI, extension runtime, and product-level behavior.
- Forensic domain logic remains outside the engine in `packages/core`, `packages/tool-adapters`, `packages/reporting`, and related schemas.
- `packages/core` must remain usable without the engine and must not import Pi-derived, terminal, provider, or concrete-tool packages.
- `packages/pi-extension` is the integration boundary between the local engine and Aïdi's forensic packages.
- `apps/cli` is the product composition root and must explicitly select Aïdi's agent directory, session directory, system prompt, toolset, and policy.
- Engine changes should be limited to runtime identity, platform behavior, provider/session behavior, terminal experience, extension capabilities, and removal of functionality outside Aïdi's scope. Forensic business logic does not belong in the fork.
- Upstream changes are reviewed and ported deliberately. Aïdi does not blindly merge or automatically track upstream releases.
- Security fixes relevant to inherited code receive priority review, with the upstream revision and local adaptation recorded.
- Aïdi must use its own provider attribution and OAuth clients. Credentials or client identities reserved for Pi must not be reused.
- The upstream MIT license and attribution remain preserved in `LICENSE` and `NOTICE.md`.

## Consequences

### Positive

- Complete control over Aïdi's identity, startup behavior, terminal interface, and supported runtime surface.
- Configuration and session isolation can be enforced by the product rather than left to user convention.
- Unrelated or unsafe inherited functionality can be removed instead of merely hidden.
- The forensic domain remains independently testable and is not coupled to the agent runtime.

### Negative

- Aïdi owns maintenance of the inherited engine code.
- Upstream security and compatibility changes require review and selective porting.
- Divergence increases the cost of adopting future upstream improvements.
- Provider and terminal behavior require broader regression testing than an extension-only project would need.
- The B7 identity rename is a clean break, read with no back-compatibility: the persisted session key `pi.virtual-model-state` became `aidi.virtual-model-state`, and the loader now matches only the new key, so any Aïdi session written before the rename loses its virtual-model router state on reload. Accepted pre-release, where the session directory is fresh and no shipped fixture carries the old key.

## Alternatives considered

- **Return to an external Pi dependency:** rejected because it would surrender control already required for independent identity, startup, command removal, and configuration isolation.
- **Put all forensic logic directly into the engine fork:** rejected because the agent runtime must not become the evidence system of record.
- **Build an entirely new agent runtime:** rejected because replacing the inherited agent loop, provider layer, session model, and terminal UI would add substantial work without improving forensic integrity.

## Forensic and security impact

The source fork does not provide a sandbox. Evidence safety, write scoping, process limits, approvals, audit recording, and dynamic-analysis containment must still be enforced in the forensic policy and tool-adapter layers.

Because inherited runtime code handles credentials, network providers, tools, sessions, and terminal input, changes under `engine/aidi/` remain security-sensitive. Provider identity, OAuth configuration, network behavior, and upstream security fixes require explicit review.
