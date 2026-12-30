# Reporting

Turns a draft written by the agent and the records of a case into the data of a
report (ADR 0018). Pure: it starts no program, reads no case, and asks no model.

| File | What it does |
| --- | --- |
| `src/draft.ts` | The structure of a draft, and the check of its shape |
| `src/inline.ts` | The markup of a sentence: `` `code` ``, `**bold**`, and citations such as `[R5]` |
| `src/support.ts` | Whether a number or a piece of code is in an output |
| `src/check.ts` | Holds every part of a draft against the answers it cites |
| `src/yara.ts` | Writes the suggested YARA rule and checks that it matches its file |
| `src/byte-map.ts` | The picture of the examined file on the cover |
| `src/build.ts` | The data for the page |
| `template/report.typ` | The page, in Typst's language. It holds no facts |
| `fonts/` | Space Grotesk and Space Mono, under the SIL Open Font License |

The check proves that a value was in an output, not that a sentence is true. A
person still has to read the report.

Typst is started by `packages/tool-adapters/src/typst.ts`, in a sandbox.
