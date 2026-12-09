# Aïdi

Aïdi is a forensic-oriented agent harness with a controlled source engine derived from [Pi](https://github.com/earendil-works/pi).

The Pi-derived runtime lives under `engine/aidi/` and is maintained as part of Aïdi. Evidence handling, provenance, policy, tool adapters, correlation, and reporting remain in independent packages so the agent runtime never becomes the evidence system of record.

## Repository structure

| Path | Responsibility |
| --- | --- |
| `apps/cli/` | Product composition root and executable startup |
| `engine/aidi/` | Controlled Pi-derived runtime fork |
| `packages/core/` | Cases, evidence, provenance, policy, and findings |
| `packages/pi-extension/` | Engine tools, commands, hooks, and renderers |
| `packages/tool-adapters/` | Safe wrappers around external forensic tools |
| `packages/reporting/` | Deterministic report generation |
| `system-prompts/` | Replaceable forensic system prompts |
| `toolsets/` and `profiles/` | Named runtime capabilities and policy selection |
| `skills/` and `prompts/` | Analyst workflows and reusable prompts |
| `schemas/` | Versioned persisted and exchanged formats |
| `tests/fixtures/synthetic/` | Generated or redistributable test evidence |
| `docs/` | Architecture, decisions, and research notes |

## Starting principles

- Original evidence is immutable by default.
- Analysis output is written to a separate case workspace.
- Every material result carries provenance.
- Observations, inferences, and findings are separate concepts.
- Tool and agent actions are auditable.
- Evidence-processing tools have no network access by default.
- The Pi-derived engine boundary and upstream provenance remain explicit.
- Forensic domain logic stays independent from the agent runtime.

Read `AGENTS.md` before making changes and `docs/architecture.md` for the package boundaries.
