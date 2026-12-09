# Aïdi

Aïdi is a personal macOS laboratory created by a research enthusiast and university student to explore LLM-assisted digital forensics, binary analysis, and contained malware research.

Built for curiosity: inspect a sample, ask questions, follow the evidence, test ideas, and learn wherever the investigation leads. Aïdi is not coursework, a professional case platform, or a forensic authority. It is playful in purpose, rigorous with evidence, and strict about containment.

## Project direction

Aïdi is being built to support:

- evidence registration and hash-first analysis;
- static inspection of files, binaries, databases, and forensic artifacts;
- correlation across normalized events, entities, timelines, and tool runs;
- question-led exploration without fixed lessons or predetermined answers;
- isolated dynamic experiments in disposable QEMU guests;
- reproducible research notes and evidence-backed findings.

The repository currently contains the controlled Pi-derived runtime and the first version of the forensic domain and correlation core. Evidence adapters, question packs, persistent storage, and QEMU analysis remain under development.

## Architecture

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
