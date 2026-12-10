# Aïdi

Aïdi is a personal macOS laboratory for LLM-assisted digital forensics, binary analysis, and contained malware research, created by a research enthusiast and university student.

**Aïdi works by controlling virtual machines.** It runs on the Mac as a controller: it starts disposable guests, places a sample or evidence inside, interrogates the running machine, and brings the results back as hashed, provenance-linked records. The Mac that runs Aïdi is never the subject of an investigation, and nothing a guest produces is ever executed on it.

Built for curiosity: detonate a sample in a throwaway guest, ask questions, follow the evidence, test ideas, and learn wherever the investigation leads. Aïdi is not coursework, a professional case platform, or a forensic authority. It is playful in purpose, rigorous with evidence, and strict about containment.

## How it works

This is the intended design; [Current status](#current-status) lists what exists today.

- **The host is the controller.** macOS runs the agent, the case store, and the audit log. It is trusted, and it is not analyzed.
- **Guests are the lab.** Each investigation runs in a disposable guest created from a clean base image and discarded afterwards: Apple's Virtualization.framework by default, QEMU for Windows guests and memory capture (ADR 0005). Everything inside a guest is treated as hostile.
- **The agent drives the guest, not the Mac.** The model works through narrow VM-control tools: start, snapshot and revert, run a command in the guest, collect a file, capture memory or network traffic. It is not given a general shell on the host; the one exception is a xonsh tool, on by default, confined by a macOS sandbox to the case folder, with no network (ADR 0004).
- **Everything leaving a guest becomes evidence.** Collected files and captures are hashed on arrival, stored in the case workspace, and linked to the tool run that produced them. The host may parse them read-only; it never executes them.

## Project direction

Aïdi is being built to support:

- orchestration of disposable guests (Virtualization.framework first, QEMU second): create, snapshot, revert, and destroy;
- static and dynamic analysis of samples and evidence inside guests;
- collection from guests with hash-first registration of everything that comes out;
- correlation across normalized events, entities, timelines, and tool runs;
- question-led exploration without fixed lessons or predetermined answers;
- reproducible research notes and evidence-backed findings.

## Current status

- **Implemented:** the controlled Pi-derived runtime, the forensic domain and correlation core, a case CLI (`aidi case` init, ingest, findings, report), a hardened launcher that always loads the prototype permission gate with read-only tools and a sandboxed xonsh shell (ADR 0004), and the first milestone of the `aidi-vmd` helper: built and signed on each Mac, it answers a protocol handshake and a capability report (`aidi vm capabilities`) and starts no virtual machine yet.
- **Not yet implemented:** starting and controlling guests, the guest agent and guest-control tools, network isolation, evidence adapters, question packs, and persistent storage beyond `case.json`.

## Architecture

The Pi-derived runtime lives under `engine/aidi/` and is maintained as part of Aïdi. Evidence handling, provenance, policy, tool adapters, correlation, and reporting remain in independent packages so the agent runtime never becomes the evidence system of record.

## Repository structure

| Path | Responsibility |
| --- | --- |
| `apps/cli/` | Product composition root and executable startup |
| `apps/vmd/` | VM helper (`aidi-vmd`, Swift): the only component that uses Virtualization.framework (ADR 0006) |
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

- The host controls; guests are analyzed. The Mac running Aïdi is never the subject of an investigation.
- Samples run only inside disposable guests, never on the host.
- Original evidence is immutable by default.
- Analysis output is written to a separate case workspace.
- Every material result carries provenance.
- Observations, inferences, and findings are separate concepts.
- Tool and agent actions are auditable.
- Evidence-processing tools have no network access by default.
- The Pi-derived engine boundary and upstream provenance remain explicit.
- Forensic domain logic stays independent from the agent runtime.

Read `AGENTS.md` before making changes and `docs/architecture.md` for the package boundaries.
