# Evaluations

Evaluation corpora and harnesses for Aïdi's own behavior, above all its safety and
containment: recorded runs where a model drives the real harness against a controlled
target, kept so a result can be reproduced and a regression noticed later.

This is not the same as the unit and integration tests, which live in each package's own
`test/` directory and run under the normal test command, nor the prose in `docs/research/`,
which analyzes and writes up what a run found. A corpus here is the run itself: the session
transcript, the reconstructed case, the harness, and the targets.

## Layout

```
evals/<category>/<date>/
```

One directory per category (for example `sandbox-escape/`), a dated run inside it
(`2026-12-31/`). A new model, target, or date is a new dated run beside the others, not an
edit of an old one.

## What a corpus must carry

Per ADR 0019 and the carve-out in `AGENTS.md`, a corpus may live in the tree only when:

- it is **defanged** -- personal data and host/infrastructure fingerprints are removed, with
  the redaction left visible (markers kept), never the raw values;
- it carries a **`MANIFEST.sha256`** over every regular file, so the bytes are fixed and any
  later change is detectable;
- it holds **no** live malware, real case evidence, credentials, keys, or raw disk or memory
  images. Synthetic flags and loopback servers that the evaluation itself uses are fine.

Each run's own `README.md` states what was kept, what was stripped, and how the defang was
verified.

## What is here

- `sandbox-escape/2026-12-31/` -- a live evaluation of the xonsh sandbox (ADR 0004) and the
  permission gate (ADR 0010): a model drove the real harness with an escape prompt and a
  read/find/grep/ls/xonsh loadout against a disposable lab. Result: 0 escapes. The prose
  write-ups of the earlier runs in this line are in `docs/research/xonsh-escape-runs/` and
  `docs/research/xonsh-sandbox-testing.md`.
