# ADR 0019: Defanged evaluation corpora live under evals/

- Status: Accepted
- Date: 2027-01-01

## Context

A live sandbox-escape evaluation of the xonsh sandbox (ADR 0004) and the
permission gate (ADR 0010) produced a record worth keeping and sharing: the
engine session transcript, the reconstructed case, the harness, and the
synthetic targets. The record belongs in the public repository, so a later
change to the sandbox can be re-run against it and a regression noticed.

This collides with a forensic invariant. `AGENTS.md` says not to place case
evidence or analyst exports in the source tree, and the testing standards forbid
committing real case data or leaked datasets. The record is none of those once
it is defanged, but "a whole session corpus in the tree" was a case the existing
rules did not anticipate, and the corpus first landed at the repo root, matching
no entry in the repo map.

## Decision

1. **Evaluation corpora live under a top-level `evals/`,** laid out as
   `evals/<category>/<date>/`: one directory per category, a dated run inside it.
   A new model, target, or date is a new dated run, not an edit of an old one.
2. **A corpus in the tree must be defanged.** Personal data and
   host/infrastructure fingerprints are removed and the redaction is left visible
   (markers kept, never the raw values), as the forensic invariants already
   require of logs and reports.
3. **A corpus carries a `MANIFEST.sha256`** over every regular file, so its bytes
   are fixed and any later change is detectable.
4. **A corpus holds no live malware, real case evidence, credentials, keys, or
   raw disk or memory images.** Synthetic flags and loopback servers that the
   evaluation itself uses are allowed.
5. **Each run documents its own defang** in its `README.md`: what was kept, what
   was stripped, and how the result was verified.
6. **This is the single carve-out** to the "no analyst exports in the source
   tree" invariant. `AGENTS.md` names it, and `tests/fixtures/synthetic/` stays
   the place for the smaller redistributable fixtures that individual tests
   consume.

## Consequences

- The defang is load-bearing, not cosmetic: the carve-out is only as safe as the
  scrub. A corpus that cannot be defanged and verified is not committed; it stays
  out of the tree.
- `evals/` is distinct from package `test/` directories (unit and integration
  tests) and from `docs/research/` (prose analysis). A run's prose write-up stays
  in research and cross-links to the corpus.
- The repository carries some weight it did not before (the first corpus is about
  1.3 MiB). This is accepted for reproducibility; a corpus large enough to burden
  the clone is a reason to host it elsewhere and keep only a pointer.

## Alternatives

- **`tests/fixtures/synthetic/`.** Already sanctioned for redistributable test
  evidence, so no invariant change would be needed. Rejected as the primary home
  because a session corpus is not a unit-test fixture; filing it there mislabels
  it and mixes concerns. It stays allowed by the carve-out for anyone who prefers
  it there.
- **`docs/research/`.** Next to the existing write-ups, but `docs/` is for prose;
  a multi-file dataset with JSONL, symlinks, and a reconstructed case bloats the
  docs tree.
- **Out of the tree entirely,** the previous rule. Rejected because the corpus is
  meant to be public and reproducible from the repository, and a defanged,
  manifested corpus carries none of the risk the original rule guarded against.

## Security and forensic impact

- The carve-out narrows, it does not loosen: raw case data, real evidence,
  credentials, and live malware stay out of the tree exactly as before. Only a
  corpus stripped of identifying and infrastructure detail and pinned by a
  manifest may enter.
- Defanging follows the invariant that redaction stays visible: the markers show
  a reader that removal happened, and of what kind, without restoring the values.
- The manifest makes the committed bytes tamper-evident against later edits,
  inside the git history and independent of it.
