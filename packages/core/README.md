# Core

Framework-independent forensic domain: canonical record types, an in-memory case
store, and correlation queries. This package must not depend on the engine, a
terminal UI, model providers, or concrete forensic tools.

## Design sources

The record model synthesizes mechanisms from surveyed systems
(`docs/research/agent-dfir-landscape.md`):

- Canonical events with typed data identifiers and normalized timestamps
  (plaso / OpenDFIR: `dfdatetime`, `dfvfs` pathspec addressing).
- Evidence-versus-claims states for findings (AgentDFIR): a model claim cannot
  masquerade as a recorded or confirmed finding without cited events.
- Correlation as pure functions over stored records (Velociraptor VQL spirit),
  not as ad-hoc report post-processing.

## Invariants enforced by the store

1. **Hash before analysis.** Evidence cannot be registered without a SHA-256.
   Registering is the only way an evidence item exists.
2. **No orphan records.** Events must cite an existing evidence item and a
   recorded tool run; links must cite existing entities and deriving events;
   findings must cite existing events and tool runs.
3. **Claims stay claims.** A finding may only be `recorded`, `confirmed`, or
   `disproved` when it cites supporting events. Human review moves
   `recorded` to `confirmed` or `disproved`.

## Record kinds

- `ForensicCase` — the container; one case, one store.
- `EvidenceItem` — registered original with hashes and acquisition source.
- `ToolRun` — one recorded execution of a tool with identity, version, args,
  status (`running`, `completed`, `failed`, `blocked`, `aborted`, `truncated`).
- `ForensicEvent` — a normalized observation: evidence, optional pathspec,
  optional timestamp with precision and timezone source, a `data_type` such as
  `macos:quarantine:entry`, the producing tool run, and free attributes.
- `Entity` / `EntityLink` — files, processes, users, network endpoints,
  applications, hosts; links cite the events they were derived from.
- `Finding` — a claim with confidence, supporting event IDs, cited tool runs,
  limitations, and an evidence-vs-claims state.

## Correlation queries

Pure functions over store lists:

- `buildTimeline` — timed events sorted chronologically, untimed events
  reported separately, optional time range.
- `correlateByHash` — entities sharing a hash value across sources, the
  universal join key.
- `buildProcessTrees` — process entity trees derived from
  `vm:process:spawn` events.

## Permission policy

`policy.ts` and `shell.ts` evaluate requests as `allow`, `ask`, or `deny`
(ADR 0003). Reading tools, including `vm_list`, `vm_log`, and `vm_panel`, are
allowed by default; everything else asks. Rules for VM tools match a recipe or
a guest name (`resource`). The engine's permission gate renders the questions.

## Scripts

- `npm run check` — TypeScript, no emit.
- `npm run test` — Vitest suite.

The in-memory store is the reference implementation; a SQLite persistence layer
with the same interface comes later.
