# ADR 0018: Reports the agent writes and Aïdi checks

- Status: Accepted
- Date: 2026-12-30

## Context

An analysis should end with a report that a person can read. Until now a case
could only list its files and tool runs in Markdown: the agent had no way to
save a conclusion, and what a tool had answered was gone when the session ended.

A language model writes good prose and also invents numbers. A report is where
an invented number does the most harm, because nobody checks it again.

## Decision

1. **Everything the agent sees is kept.** The answer of every tool that looks at
   the case is saved in `<case>/runs/` and recorded as a tool run with its
   SHA-256. Each gets a short label, `R1`, `R2`, and so on, and the agent sees
   the label with the answer.
2. **The agent saves conclusions with `finding_add`,** each with the runs that
   show it. A finding says `recorded`; only a person can make it `confirmed`.
3. **The agent writes the text, Aïdi checks it.** `report_write` takes a draft in
   a fixed structure. Every number and every piece of code in it must appear in
   the output of a run that the same sentence cites. One that does not, and the
   report is refused, with a list of what to fix. A model cannot argue with this
   check: it compares text.
4. **What needs no words comes from the case:** file names, sizes, hashes, the
   picture of the file, the list of runs, and who wrote the report.
5. **A report must say what was not proved.** A draft without it is refused.
6. **A report suggests a YARA rule,** or says why there is none. The agent
   chooses the strings and gives the reason for each. Aïdi writes the rule, so
   its grammar cannot be wrong, and refuses a string that is not in the file. A
   packed file gets one set of strings for each form. The rule is tried on the
   other files of the case, and the report says what it matched.
7. **One template,** in `packages/reporting/template/`. No logo. The cover is a
   picture of the examined file, one square per piece, so no two covers are
   alike. Black for the screen and white for paper, from the same data.
8. **Typst draws the PDF.** It is one program, it needs no network, and the same
   input gives the same bytes. It must be installed (`brew install typst`), and
   it runs in a sandbox that can read only the report and its fonts. Text from a
   case reaches it as JSON data and is never interpreted as markup.
9. **The agent reports back by itself.** When it has finished examining a file it
   saves its findings, writes the report, and tells the user in a few lines what
   it found and that `/report` opens it.
10. **Both tools are allowed without a question.** They write only in the case. A
   deny rule still wins.
11. **`packages/reporting` stays pure:** data in, data out. It starts no program
    and reads no case. The engine may import it, which changes the dependency
    table in `AGENTS.md`.

## Consequences

- A case grows by what its tools answered, at most 50 KB for most calls.
- The folder of a report holds its data and its template, so the PDF can be made
  again later, also without Aïdi.
- A number the agent worked out in its head is refused. It has to compute it with
  a tool, which leaves a run to cite.

## What the check cannot do

It proves that a number was in an output, not that the sentence around it is
true. "The file has 190 sections" passes if the output says 190 about something
else. It does not check numbers written as words. A person must still read the
report, and its cover says whether one has.

The YARA rule matches its own file. Whether it also matches harmless ones is
known only for the files in the case. The report calls it a suggestion.

## Alternatives considered

- **HTML printed by Chrome.** Rejected: a large program for one page, output that
  differs between versions, and it adds its own header with the date and title.
- **LaTeX.** Rejected: large, and text from a hostile file could be run as code.
- **A second model that checks the first.** Rejected as the main check: not
  repeatable, and it can be talked into an answer. It could be added later.
- **Placeholders that Aïdi fills in.** Tried in a prototype. It works, but the
  agent must name every number first, and the text becomes hard to write.

## Security and forensic impact

Findings and reports now cite saved outputs with a hash, so a reader can go from
a sentence to the bytes behind it. The saved outputs hold content from hostile
files: they are data, never instructions, and never executable. The case folder
stays on this Mac. Writing a report sends nothing that the agent had not already
sent to its model provider.
