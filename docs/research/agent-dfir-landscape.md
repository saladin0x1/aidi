# Agent-DFIR Landscape

Every system found (2026-12-09) where an LLM agent performs digital-forensics work,
or where a forensic platform added AI. Grouped by category, with stage, capabilities,
and the specific idea worth taking. Links are to primary sources.

## Open-source agent-forensics projects

### Agentic-DFIR (SIFT) — `Juwon1405/agentic-dfir`

Autonomous DFIR agent on top of the SANS SIFT Workstation. Go/Python, MIT, with a
test suite and demo runner. Its defining idea: **architecture-first, not
prompt-first**.

- 48 typed, read-only native forensic functions + 25 SIFT adapters (73 tools)
  exposed through a custom MCP server.
- Destructive capabilities (`execute_shell`, `write_file`, `mount`) are
  **structurally blocked at the architecture level** (`ToolNotFound`), not merely
  discouraged by prompt.
- A 10-phase YAML methodology playbook drives the agent.
- A **contradiction handler** halts and flags `UNRESOLVED` when evidence conflicts
  (e.g., MFT timestamps vs EVTX records) instead of silently picking one.
- SHA-256 audit chain over actions.

Take for Aïdi: typed read-only tool surface with structural blocking; YAML playbook;
contradiction handling; audit chain.

### AgentDFIR — `efij/AgentDFIR`

The inverse problem: DFIR **for** AI agents — acquiring and reconstructing activity
traces of Claude Code, Cursor, Gemini CLI, Copilot from live machines or images.

- **Evidence-versus-claims state model**: `Asked -> Claimed -> Recorded -> Confirmed /
  Disproved`. An LLM's narrative can never jump straight to evidence; claims must
  be confirmed by records.
- MITRE ATLAS/ATT&CK coverage mapping, cross-case correlation (`correlate-cases`).

Take for Aïdi: the evidence-vs-claims state machine for the findings model — a
direct, mechanical implementation of "keep observations, inferences, and findings
distinct."

### memory-lane — `robbgatica/memory-lane`

Volatility 3 wrapped as an MCP server: "turn any LLM into a memory forensics
expert." Autonomous loops over raw memory dumps: `pslist`, `malfind`, sockets,
timelines, with command provenance tracked.

Take for Aïdi: memory forensics as a producer emitting normalized events.

### MemoryInvestigator — `jan-hendrik-lang/MemoryInvestigator`

Streamlit app automating Windows RAM analysis: Volatility 3 + LLM + RAG, and a
**Tree-of-Table** algorithm that decomposes deep queries over memory dumps. Local.

Take for Aïdi: bounded, structured table queries instead of dumping raw tool output.

### LLM_Agent_Cybersecurity_Forensic — `AnonProfileSubmission/...`

LangGraph agent for autonomous PCAP triage: detects CVEs, maps affected services,
emits structured reports. Prototype-grade.

Take for Aïdi: report output as structured records, not prose blobs.

### Forensia — `sumeshi/forensia`

"Your AI assistant for weekend forensics." Windows artifacts (MFT, EVTX, Prefetch,
Registry) ingested locally, detection rules applied inside an **iterative
hypothesis-testing loop**; local LLMs so enterprise evidence never leaves the
machine. Experimental.

Take for Aïdi: local-first stance; hypothesis-test loop shape.

### Vigia — `annatchijova/vigia-intent-analysis`

AI-native semantic analysis treating investigation as a **contest of
interpretations**: multi-agent setup, evidence mapped via MCP, provenance tracing,
and **explicit abstention** when chains of custody or meaning cannot be verified.

Take for Aïdi: abstention as a first-class outcome (already in the forensic
system prompt: state uncertainty, never fabricate).

### AgentTrace — `piyush295/agenttrace`

Forensic reconstruction for AI-agent incidents: local-first, zero-dependency;
normalizes logs into a unified format (UFE), verifies integrity and chain of
custody, builds causal timeline graphs. Aligned to MITRE ATLAS and EU AI Act
Art. 12.

Take for Aïdi: causal timeline graph as a first-class rendering of the event store.

## Platform LLM integrations

### Timesketch LLM analyzers + Sec-Gemini agent

Timesketch (Google) integrates LLMs as background analyzers: `llm_summarize`,
`llm_starred_events_report`, **`nl2q`** (natural language -> timeline query),
`llm_synthesize` (narrative drafting), and a large-scale `log_analyzer` over
millions of events. Backends: Vertex AI/Gemini, **Ollama (self-hosted)**, Sec-Gemini.
Architecture: Celery analyzer workers + feature orchestrator + streaming provider
(NDJSON).

The **Sec-Gemini Digital Forensic Agent** (shown at Black Hat/DEF CON 2025) runs
autonomous analysis and threat hunting without predefined signatures, using an
**Exploration Graph as agent memory**, iteratively fetching data and drafting
attack chains for human analysts to review and edit.

Take for Aïdi: exploration-graph-as-memory (roughly our correlation store); NL -> query
over a queryable case store; outputs are drafts a human confirms.

### Velociraptor (no LLM, but the pattern-setter)

VQL — a query language over OS artifacts — with artifacts as versioned YAML
packages; server-side VQL joins correlate collections; dead-disk analysis via
remapping. No LLM, yet it defined "correlation as repeatable query, not script."

Take for Aïdi: correlation queries as saved, versioned, reviewable objects.

## Commercial copilots (closed; validate the space)

| Product | What its AI actually does |
|---|---|
| **Binalyze AIR / AIRA** | AI assistant + MCP server bridging LLMs to the AIR platform: NL queries over evidence, artifact inventory, attack-path narratives from the DRONE engine |
| **Cado AI Investigator** (Darktrace) | Cloud-native capture + LLM explanations of file behavior, cloud-log parsing; built-in and local LLM options |
| **Magnet Copilot** (AXIOM) | Chat Q&A over case artifacts **with exact evidence citations**, translations, NL filter building, deepfake detection; has an offline mode |
| **Cellebrite Genesis** | Agentic AI across mobile/digital evidence, relationship threading across disparate sources |

None documents fully local, macOS-native, agent-loop operation. All are evidence
platforms with AI bolted on, not agent harnesses with forensic policy built in.

Take for Aïdi: "chat with exact evidence citations" (findings cite event IDs and
tool-run IDs).

## Practitioner setups (the "Claude Code in a VM" pattern)

- Claude Code + Velociraptor MCP: generating VQL artifacts and fleet hunts from
  natural language (shaddy43, "From Alert to Answer").
- Claude Code + LimaCharlie: malware analysis and D&R rule generation.
- Claude Code + idalib (Hex-Rays): natural-language-driven reverse engineering.
- Mallory "Mortex": Claude Code configured as a malware analysis system.

The strongest pattern among them is **"sealed evidence"**: raw sample bytes are
handled by deterministic code inside an isolated VM; the LLM only ever sees
processed text/structured artifacts via a shared blackboard, never raw hostile
bytes.

Take for Aïdi: the sealed-evidence pattern — agents see normalized events, not
raw evidence bytes.

## Academic work

- A-MEM: Agentic Memory for LLM Agents (arXiv 2502.12110) — dynamic Zettelkasten
  memory for agents; public code.
- Agent Zero Memory (arXiv 2608.29606) — provenance-aware long-term memory:
  episodic timelines, entity-event knowledge graphs, hierarchical documents.
- Awesome-Agentic-Security (TMLR 2026 survey companion) — curated paper list.

Peer-reviewed *memory-forensics-specific* agent architectures remain sparse; most
automation lives in the open-source projects above. No standard benchmark exists
for agent accuracy on anti-forensic artifacts.

## Cross-cutting gaps (from the survey)

1. No cryptographic provenance linking the raw evidence stream to the final
   AI-synthesized report.
2. Policy enforcement is prompt-level in most setups, not structural.
3. Audit trails rarely capture *why* an agent discarded contradictory events.
4. Nothing is local, macOS-native, and ingest-first at the same time.
