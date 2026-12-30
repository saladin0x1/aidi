# Architecture

## Strategy

Aïdi maintains a controlled source engine derived from Pi under `engine/aidi/`. The fork provides the agent runtime, provider layer, sessions, terminal UI, extension host, and product-level behavior. Upstream changes are reviewed and ported deliberately rather than inherited automatically.

Aïdi is configuration-isolated from Pi. The product host always supplies dedicated agent and session directories and never discovers or imports the user's existing `~/.pi/agent` state. Providers, credentials, models, extensions, MCP servers, and packages are configured independently for Aïdi.

The forensic domain must remain usable without the engine. This keeps evidence models, policy decisions, tool normalization, and report generation testable and prevents the agent framework from becoming the evidence system of record.

## Layers

### `engine/aidi`

The controlled Pi-derived engine owns the agent loop, provider integration, sessions, terminal UI, extension runtime, and inherited runtime utilities. It may be changed for Aïdi's identity, platform behavior, provider/session behavior, terminal experience, extension capabilities, and removal of functionality outside the product scope.

It does not own evidence records, forensic policy, tool normalization, correlation, or reports. Provider attribution and OAuth clients must identify Aïdi rather than reuse identities reserved for Pi.

### `packages/core`

Owns stable domain concepts:

- cases and case policy;
- evidence identity and hashes;
- derived artifacts and provenance links;
- observations, inferences, and findings;
- tool-run and audit-event records;
- shared error/result types.

It has no dependency on the engine, terminal UI, model providers, or concrete forensic tools.

### `packages/tool-adapters`

Wraps external programs such as file identification, metadata extraction, disk analysis, memory analysis, timeline generation, or rule scanning tools.

Each adapter is responsible for capability detection, safe argument construction, process limits, version capture, output parsing, and normalization into core types. Adapters never decide UI policy.

### `packages/reporting`

Turns a draft written by the agent and the records of a case into the data of a report (ADR 0018). It refuses a number or a piece of code that no cited answer shows. It is pure: it runs no program, reads no case, and asks no model. It also holds the one page template and its fonts. `packages/tool-adapters` draws the page with Typst, in a sandbox.

### `engine/aidi/packages/forensic-agent/src/extensions/aidi`

Aïdi's own engine features, compiled into the engine and always loaded (ADR 0010): the permission gate, the case of the session's folder (ADR 0009), the xonsh, task, and VM tools, the saved answers, findings, and reports (ADR 0018), the notes that report finished work to the agent (ADR 0012), and the panel behind `/vms` and `/tasks`. They render questions and state; decisions come from `packages/core`, and execution from `packages/tool-adapters`.

### `apps/cli`

Composes the local engine, resources, extension, storage, and UI into the `aidi` executable. It is responsible for forcing Aïdi-specific agent and session directories so Pi's global configuration cannot be inherited accidentally. Business logic should not accumulate here.

### `apps/vmd`

`aidi-vmd`, a small Swift program built and ad-hoc signed on each Mac, and the only component that uses Virtualization.framework or launches QEMU (ADRs 0005 and 0006). The harness starts it as a child process per session and speaks JSON-RPC 2.0 over its standard input and output; the protocol is versioned in `schemas/vmd-protocol/`. It imports no repository package, and no TypeScript package links it: it is reached only through that protocol, by the client in `packages/tool-adapters`. It configures guests and carries data; it makes no policy decisions and parses no hostile content. It boots a copy-on-write clone of a golden disk per guest and deletes it afterwards. The harness bakes golden disks from the recipes in `images/`, so network access and image parsing stay outside the helper; the agent reaches guests only through the `vm_*` tools and the permission gate.

## Runtime data

Runtime case data must live outside the repository and outside the folder being examined: `~/.aidi/cases/<name>-<id>/` (ADR 0009). A case workspace separates:

| Location | Purpose |
| --- | --- |
| `case.json` | Versioned case metadata and policy reference |
| `folder.json` | The folder the case was made for |
| `evidence/` | Frozen, read-only copies named by SHA-256; large files on another volume are kept by reference |
| `files/` | The same copies under their original names, for tools |
| `derived/` | Extracted and transformed artifacts |
| `audit/` | Append-only material action records |
| `indexes/` | Search and timeline indexes |
| `runs/` | What each tool answered, with its hash in `case.json` (ADR 0018) |
| `reports/` | Reports, numbered: the PDFs, their data, and the template |
| `working/` | Bounded, disposable analysis workspace |
| `tasks/` | One folder per background task: its output and `task.json` (ADR 0012) |

The exact on-disk format will be defined by versioned schemas. Engine session files are not substitutes for case records or the audit ledger.

## Dependency direction

```mermaid
flowchart TD
    CLI[apps/cli] --> Engine[engine/aidi]
    CLI --> Adapters[packages/tool-adapters]
    CLI --> Reporting[packages/reporting]
    Engine --> Reporting
    CLI --> Core[packages/core]
    Engine --> Adapters
    Engine --> Core
    Adapters --> Core
    Adapters -. JSON-RPC over stdio .-> VMD[apps/vmd]
    Reporting --> Core
```

The root forensic packages point inward toward `core`. The integration and CLI layers may depend on the local engine, but `core`, adapters, and reporting must not depend on it.

## Security model

Aïdi assumes that all evidence and tool output may be malicious. The Pi-derived engine and its in-process extensions are not a sandbox. Dynamic sample execution belongs only in an approved disposable guest (ADRs 0005 and 0008); other high-risk operations require an explicitly documented containment boundary.

Permission intent and execution authority are separate control planes:

1. `packages/core` evaluates typed requests as allow, ask, or deny;
2. the engine's permission gate intercepts agent tool calls, renders human questions, and records redacted decision metadata;
3. the tool adapter or execution boundary resolves canonical paths, enforces evidence and workspace rules, constructs argv, limits resources, and gates egress;
4. the selected containment boundary restricts the resulting process and operating-system capabilities.

A UI confirmation records intent but cannot bypass adapter checks or make host sample execution safe. Model output may advise, but it cannot grant permission or satisfy a human-only checkpoint. Stronger denials are monotonic: a remembered approval, hook, classifier, stale process, or later inspection must not revive a denied action.

Shell command-text matching is a bypassable defense-in-depth guard, not a hard security floor. See [ADR 0003](decisions/0003-permission-intent-and-containment.md).

## Standards alignment

Aïdi's forensic invariants (`AGENTS.md`) follow the principles of the ISO/IEC
27037 family. It aligns with them in principle; it does **not** claim formal
conformance or a legal chain of custody.

| Aïdi invariant | ISO/IEC principle |
| --- | --- |
| Hash before analysis: SHA-256 on ingest, enforced in `CaseStore` | 27037, integrity at acquisition |
| Evidence is immutable; never modify, rename, mount read-write, or execute the original | 27037, preservation and non-alteration |
| Analysis writes go to a separate case workspace, never beside the source | 27037, work on a copy |
| Provenance: source evidence, tool, version, parameters, and time on every result | 27037 and 27042, documented handling |
| Observation, inference, and finding kept distinct; reports trace to stored runs | 27042, analysis and interpretation |
| Failures, truncation, and gaps stay visible; absence is not proof | 27041, a suitable and defensible method |

**The deliberate stop.** Invariant 8 refuses to assert a complete chain of
custody without the external records and controls a case requires. Aïdi records
handling events and preserves integrity; it does not certify custody. The
correct claim is "follows the preservation principles of ISO/IEC 27037", not
"ISO/IEC 27037 certified".

- **ISO/IEC 27037:2012** covers identification, collection, acquisition, and
  preservation. The preservation part is the evidence freeze above.
- **ISO/IEC 27042:2015** covers the analysis and interpretation of evidence.
- **ISO/IEC 27041:2015** covers assuring that an investigative method is
  suitable, and **27043:2015** the overall investigation process.

## Initial implementation order

1. Core case/evidence/provenance types and schemas.
2. Append-only audit writer and deterministic manifest hashing.
3. Safe file-identification and hashing adapters.
4. Engine extension exposing read-only ingest and inspection tools.
5. Minimal CLI host and case selector.
6. Reporting and additional forensic adapters.
