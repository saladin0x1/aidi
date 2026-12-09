# Architecture

## Strategy

Aïdi uses Pi as the agent runtime and interaction layer. Forensic behavior is added through a Pi extension and, where a dedicated executable is useful, a small SDK host.

Aïdi is configuration-isolated from Pi. The SDK host always supplies dedicated agent and session directories and never discovers or imports the user's existing `~/.pi/agent` state. Providers, credentials, models, extensions, MCP servers, and packages are configured independently for Aïdi.

The forensic domain must remain usable without Pi. This keeps evidence models, policy decisions, tool normalization, and report generation testable and prevents the agent framework from becoming the evidence system of record.

## Layers

### `packages/core`

Owns stable domain concepts:

- cases and case policy;
- evidence identity and hashes;
- derived artifacts and provenance links;
- observations, inferences, and findings;
- tool-run and audit-event records;
- shared error/result types.

It has no dependency on Pi, the terminal UI, model providers, or concrete forensic tools.

### `packages/tool-adapters`

Wraps external programs such as file identification, metadata extraction, disk analysis, memory analysis, timeline generation, or rule scanning tools.

Each adapter is responsible for capability detection, safe argument construction, process limits, version capture, output parsing, and normalization into core types. Adapters never decide UI policy.

### `packages/reporting`

Transforms structured case data into deterministic reports. It does not run forensic tools, mutate evidence, or ask a model to invent missing support.

### `packages/pi-extension`

Connects Pi to Aïdi. It registers narrow tools and commands, enforces policy at agent boundaries, records tool activity, adds forensic context, and renders structured results.

### `apps/cli`

Composes the SDK session, resources, extension, storage, and UI into the `aidi` executable. It is responsible for forcing Aïdi-specific agent and session directories so Pi's global configuration cannot be inherited accidentally. Business logic should not accumulate here.

## Runtime data

Runtime case data must live outside the repository. A case workspace is expected to separate:

```text
case-root/
├── case.json
├── evidence/          # references or controlled copies; policy-dependent
├── derived/           # extracted and transformed artifacts
├── audit/             # append-only action records
├── indexes/           # search/timeline indexes
├── reports/           # rendered reports
└── tmp/               # disposable bounded working data
```

The exact on-disk format will be defined by versioned schemas. Pi session files are not substitutes for case records or the audit ledger.

## Dependency direction

```text
                         ┌────────────────────┐
                         │      apps/cli      │
                         └──────┬──────┬──────┘
                                │      │
                     ┌──────────▼─┐  ┌─▼──────────────┐
                     │pi-extension│  │   reporting    │
                     └─────┬───┬──┘  └──────┬─────────┘
                           │   │            │
                 ┌─────────▼┐  │            │
                 │ adapters │  │            │
                 └─────┬────┘  │            │
                       └────────▼────────────▼
                              core
```

Dependencies point inward toward `core`. No inward package imports from an outer layer.

## Security model

Aïdi assumes that all evidence and tool output may be malicious. Pi itself is not a sandbox, so strong isolation must come from a container, VM, restricted user, or a dedicated execution service.

Policy is enforced in at least two places:

1. the Pi boundary, before an agent-requested action is accepted;
2. the tool adapter or execution boundary, where the action is actually performed.

A UI confirmation is useful for intent but is not sufficient enforcement.

## Initial implementation order

1. Core case/evidence/provenance types and schemas.
2. Append-only audit writer and deterministic manifest hashing.
3. Safe file-identification and hashing adapters.
4. Pi extension exposing read-only ingest and inspection tools.
5. Minimal CLI host and case selector.
6. Reporting and additional forensic adapters.
