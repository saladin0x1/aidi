# Positioning Matrix

Capability comparison of the surveyed systems against Aïdi's plan, followed by the
synthesis: which mechanism Aïdi takes from which source, and the resulting niche.

Legend: ✅ yes · ⚠️ partial / undocumented · ❌ no. "Aïdi" rows reflect the planned
design in `AGENTS.md` and `docs/architecture.md`, not current code.

## Matrix

| System | Open source | Local-first | macOS | Agentic loop | Read-only tool gating (structural) | Evidence registry (hash-first) | Correlation store (queryable) | Findings cite evidence | Dynamic analysis layer | DFIQ-style question packs |
|---|---|---|---|---|---|---|---|---|---|---|
| Agentic-DFIR (SIFT) | ✅ | ✅ | ❌ | ✅ | ✅ (ToolNotFound) | ⚠️ SHA-256 audit | ❌ | ⚠️ | ❌ | ✅ YAML playbook |
| AgentDFIR (efij) | ✅ | ✅ | ⚠️ | ❌ (targets agent traces) | n/a | ✅ claims model | ⚠️ cross-case | ✅ states | ❌ | ❌ |
| memory-lane | ✅ | ✅ | ⚠️ | ✅ | ⚠️ MCP | ❌ | ❌ | ❌ | ❌ (memory only) | ❌ |
| MemoryInvestigator | ✅ | ✅ | ⚠️ | ⚠️ RAG loop | ❌ | ❌ | ⚠️ Tree-of-Table | ❌ | ❌ | ❌ |
| Forensia | ✅ | ✅ | ❌ | ✅ hypothesis loop | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Vigia | ✅ | ⚠️ | ❌ | ✅ multi-agent | ❌ | ⚠️ provenance | ⚠️ | ✅ abstention | ❌ | ❌ |
| Timesketch + Sec-Gemini | ✅ | ⚠️ Ollama | ❌ | ✅ | n/a | ❌ | ✅ OpenSearch + graph | ⚠️ drafts | ❌ | ✅ imports DFIQ |
| Binalyze AIRA | ❌ | ❌ | ⚠️ | ✅ | n/a | ✅ platform | ✅ platform | ✅ | ❌ | ❌ |
| Cado AI Investigator | ❌ | ⚠️ local LLM | ❌ | ✅ | n/a | ✅ platform | ✅ platform | ⚠️ | ⚠️ sandboxed detonation | ❌ |
| Magnet Copilot | ❌ | ⚠️ offline mode | ⚠️ | ⚠️ chat | n/a | ✅ platform | ✅ platform | ✅ citations | ❌ | ❌ |
| Cellebrite Genesis | ❌ | ❌ | ❌ | ⚠️ | n/a | ✅ platform | ✅ platform | ⚠️ | ❌ | ❌ |
| Practitioner MCP setups | ✅ (configs) | ✅ | ⚠️ | ✅ | ⚠️ prompt-level | ❌ | ❌ | ❌ | ⚠️ VM sandboxing | ❌ |
| **Aïdi (planned)** | ✅ | ✅ | ✅ | ✅ | ✅ toolsets + policy | ✅ ingest-first | ✅ SQLite case store | ✅ event IDs | ✅ QEMU layer | ✅ skills/ |

Reading the matrix: every column has at least one ✅ somewhere — no mechanism Aïdi
plans is unproven. No row has all ✅ — no system combines them. The commercial
rows are platforms with AI added; the open rows are prototypes with gaps
(provenance, policy, or correlation). Aïdi's niche is the combination, locally,
on macOS.

## The synthesis: mechanism → source → Aïdi home

| Mechanism | Stolen from | Lives in |
|---|---|---|
| Typed read-only tool surface; destructive ops structurally absent | Agentic-DFIR (SIFT) | `toolsets/` + policy layer; engine tool registry |
| Evidence-vs-claims states (`Claimed` ≠ `Confirmed`) | AgentDFIR (efij) | `packages/core` findings model |
| Contradiction handling (halt + flag, never silently pick) | Agentic-DFIR (SIFT) | correlation engine + findings |
| Exploration graph as agent memory | Timesketch Sec-Gemini | correlation store (events + entities + links) |
| NL → query over a queryable case store | Timesketch `nl2q` | agent tools over the case DB |
| Sealed evidence: agents see normalized events, never raw bytes | practitioner "sealed evidence" pattern | adapter normalization boundary |
| Volatility/memory as event producer | memory-lane | `packages/tool-adapters` memory set |
| Correlation as saved, versioned queries | Velociraptor VQL artifacts | correlation query library in `core` |
| Question → approach knowledge packs | DFIQ | `skills/` YAML |
| Chat answers with exact evidence citations | Magnet Copilot | findings citing event/tool-run IDs |
| Abstention when provenance can't be verified | Vigia | forensic system prompt + findings states |
| Local-first, no cloud leakage | Forensia | the whole design (offline by default) |
| Causal timeline graph rendering | AgentTrace | `packages/reporting` |

## Confirmed differentiators (what to say when asked "how is this different")

1. **Ingest-first evidence registry** — tools accept evidence IDs, not paths;
   nothing is analyzed before it is hashed and registered. No surveyed system
   does this.
2. **Correlation store as agent memory** — one SQLite case DB holding normalized
   events, entities, links, tool runs, findings; the agent navigates it by query
   instead of re-reading raw tool output.
3. **macOS-local** — the entire surveyed field is Linux/Windows/cloud; nothing
   runs as a local macOS agent harness.
4. **QEMU as a first-class dynamic layer** — detonation, memory acquisition
   (`dump-guest-memory`), and overlay-diff change recording emit the same event
   schema as static producers; CAPE-style correlation without CAPE's Linux/KVM
   infrastructure.
5. **Reproducibility by construction** — every finding cites event IDs; every
   event cites a tool run; every tool run cites tool + version + args. The gap
   every survey source complained about (no provenance from evidence to AI
   conclusion) is closed structurally.

## Honest counterpoints (what exists that we should not rebuild)

- Timesketch + Ollama already gives collaborative timeline analysis with LLM
  analyzers, at server scale. Aïdi stays single-analyst, local — do not grow
  server features.
- Velociraptor already owns fleet collection. Aïdi is dead-disk and single-host
  analysis; do not build remote clients.
- CAPE already owns industrial detonation. If a CAPE instance ever becomes
  available, it is one more producer (its JSON report), not a competitor to the
  QEMU layer.
