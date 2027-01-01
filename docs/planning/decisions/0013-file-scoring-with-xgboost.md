# ADR 0013: File scoring with XGBoost

- Status: Accepted
- Date: 2026-12-30

## Context

Aïdi will receive real malware. An analyst with many files needs to know where
to look first. A language model cannot judge a program from its bytes, and its
opinion is not reproducible. A small trained model can give the same number for
the same file every time, on this Mac, without a network.

EMBER2024 publishes facts and answers for 3.2 million files under Apache-2.0,
and ready-made LightGBM models. The project needs XGBoost, so it trains its own.
`docs/research/elf-malware-classifier.md` has the training and the results.

## Decision

1. **The language model guides, XGBoost scores.** The agent calls `score_file`
   and explains the answer. It cannot change the score.
2. **Linux programs first.** Every other file is refused as "not scored". A
   number for a kind of file the model never saw would mean nothing.
3. **A score is an observation.** It is stored as an `ml:score:elf` event with
   the evidence, the model's SHA-256, and the alarm level. It is never a
   finding, and no code turns it into one.
4. **The words are fixed:** "suspicious" or "not flagged", never "malware" or
   "clean". Every answer carries the model's error rates.
5. **Scoring never runs the file.** It reads the frozen copy (ADR 0009) in a
   sandbox of its own that cannot write, connect, start a program, or open the
   case. Running a sample stays under ADR 0008.
6. **It is allowed without a question,** like `read`. It is local and changes
   nothing but the case records. A deny rule still wins.
7. **No packages at run time.** XGBoost trains the model. The scorer walks the
   trees with Python's standard library, and the training script stops if the
   two disagree.
8. **The model is pinned.** Its SHA-256 is in `card.json` with the hashes of the
   training data, the settings, and the results. A different file is refused.

## Consequences

- The model misses about 8% of malware like that in the test, about two thirds
  of malware that antivirus products missed at first, and more as it ages.
- 1.4% false alarms sounds small, but most files are harmless, so in an ordinary
  folder most alarms are false.
- The model file adds 1.2 MB to the repository.
- The scorer also accepts records that EMBER2024 published about a file. They
  allow a demonstration with real malware without having any. The answer says
  that the file itself is not there.

## Alternatives considered

- **EMBER2024's ready-made model** (`EMBER2024_all.model`). It works and covers
  Windows, but it is LightGBM, and it scored a harmless Windows program 0.957.
- **Installing XGBoost next to Aïdi.** Rejected: more to install and more code
  that touches hostile files, for the same numbers.
- **Letting the language model decide.** Rejected: not reproducible, and text in
  a file could talk it into an answer.
- **An online service.** Rejected here: it sends evidence off the machine.

## Security and forensic impact

The scorer reads hostile bytes. Its sandbox, a time limit, a size limit, and a
checked answer contain a file that attacks it. An attacker who knows the model
can lower a score, so a low score is never a reason to stop looking. Scores are
repeatable: the same file and model give the same number.
