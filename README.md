# Aïdi

Aïdi is a forensic-oriented agent harness built on [Pi](https://github.com/earendil-works/pi).

The project is currently in the architecture and scaffolding phase. The initial strategy is to reuse Pi through extensions and the TypeScript SDK while keeping evidence handling, provenance, policy, tool adapters, and reporting in independent packages.

## Repository structure

```text
Aïdi/
├── AGENTS.md
├── apps/
│   └── cli/                  # Branded SDK host and composition root
├── packages/
│   ├── core/                 # Case, evidence, provenance, policy, findings
│   ├── pi-extension/         # Pi tools, commands, hooks, and renderers
│   ├── tool-adapters/        # External forensic-tool wrappers
│   └── reporting/            # Deterministic case reports
├── skills/                   # Forensic workflow skills
├── prompts/                  # Reusable analyst prompts
├── schemas/                  # Versioned persisted/wire schemas
├── tests/
│   ├── unit/
│   ├── integration/
│   └── fixtures/synthetic/
├── docs/
│   ├── architecture.md
│   └── decisions/
├── examples/
└── scripts/
```

## Starting principles

- Original evidence is immutable by default.
- Analysis output is written to a separate case workspace.
- Every material result carries provenance.
- Observations, inferences, and findings are separate concepts.
- Tool and agent actions are auditable.
- Evidence-processing tools have no network access by default.
- Pi is extended before it is forked.

Read `AGENTS.md` before making changes and `docs/architecture.md` for the package boundaries.
