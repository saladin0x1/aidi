# Research

Prior-art research that feeds Aïdi's design. Everything here was gathered from live
sources; each document records what exists, what stage it is at, and what Aïdi takes
from it.

## Contents

- [`agent-dfir-landscape.md`](./agent-dfir-landscape.md) — survey of every existing
  "LLM agent doing forensics" system found: open-source projects, platform
  integrations, commercial copilots, practitioner setups, and academic work.
- [`positioning-matrix.md`](./positioning-matrix.md) — comparison matrix of those
  systems against Aïdi's planned capabilities, the gap analysis, and the exact
  design elements Aïdi synthesizes from each source.
- [`macos-vm-isolation.md`](./macos-vm-isolation.md) — VM control and guest
  isolation on macOS: Virtualization.framework and QEMU by platform, the
  helper's trust boundary, vsock control, warm pools, memory acquisition,
  network isolation, signing, and host confinement. Feeds ADRs 0005 to 0008.
- [`guest-agent.md`](./guest-agent.md) — the in-guest agent: vsock for VZ
  guests and virtio-serial for QEMU guests, one framing protocol for both, Go
  with the standard library only, offline traceable builds, prior-art agents,
  and hardening against a hostile guest. Feeds ADR 0006.
- [`windows-lab-guests.md`](./windows-lab-guests.md) — Windows guests: which
  evaluation images exist, building a minimal image from Microsoft's ISO by
  recipe, switching off Microsoft's interference, firmware limits under hvf,
  warm starts from a saved RAM state, freshness after restore, and the
  detection surface. Feeds ADRs 0005, 0006, and 0008.
- [`mistral-vibe-harness.md`](./mistral-vibe-harness.md) — how Mistral Vibe
  (Apache-2.0) runs its agent loop, foreground and background processes,
  tools, subagents, hooks, approvals, and shared server, read from the
  installed source; what `aidi-vmd` borrows and where Aïdi differs. Feeds
  ADR 0006.
- [`background-tasks.md`](./background-tasks.md) — how Mistral Vibe and Claude
  Code run long commands and tell the agent when they end, what users report
  going wrong, and Aïdi's answers. Feeds ADR 0012.
- [`xonsh-sandbox-testing.md`](./xonsh-sandbox-testing.md) — what keeps a
  shell command off the network and inside its case, why each sandbox rule is
  there, how it is tested, and the runs in which a model tried to get out
  ([`xonsh-escape-runs/`](./xonsh-escape-runs/)). Belongs to ADR 0004.
- [`windbg-native-tool.md`](./windbg-native-tool.md) — WinDbg as an Aïdi
  tool: Microsoft's MCP server and its tools, Secure Mode and XPIA, which
  debugger transports a Mac can reach, offline symbols, unattended install,
  and open-source servers. Feeds the WinDbg ADR (0011, not written).
- `elf-malware-classifier.md` — what EMBER2024 gave us, the ready-made model we
  tested first (`EMBER2024_all.model`), and how we trained our own XGBoost model:
  features, criteria, and results (ADR 0013).

## Method

Web research of primary sources (GitHub repositories, vendor documentation,
conference material, arXiv) performed 2026-12-09. Claims are attributed to their
source; anything unverified is marked as such. This directory is the reference
base for design decisions — when Aïdi adopts a mechanism (typed read-only tools,
evidence-vs-claims states, exploration-graph memory), the origin is recorded here.

## Standing conclusions

1. The space is real and converging: multiple independent projects arrived at the
   same principles Aïdi's AGENTS.md already states (read-only tool surfaces,
   provenance, human review of AI conclusions).
2. Nobody combines: local macOS operation, an ingest-first evidence registry, a
   canonical correlation store, DFIQ-style question packs, and a QEMU dynamic
   layer. Each exists separately.
3. The recurring failure mode in weaker systems is the LLM narrative being
   accepted as evidence. Every strong system has a structural answer to it.
