# Reports

When the agent has finished examining a file, it saves its conclusions, writes a report as a PDF, and tells you in a few lines what it found. You can also ask for a report at any time, or say that you want none.

| Command | What it does |
| --- | --- |
| `/report` | Open the newest report of this case |
| `/report print` | Open the white version, for paper |
| `/report by <name>` | Put this name on every new report |

Reports need [Typst](https://typst.app): `brew install typst`. It draws the page on your Mac, without a network.

## Where the numbers come from

Aïdi saves the answer of every tool that looks at the case, as `R1`, `R2`, and so on, in the case's `runs/` folder with its SHA-256. The agent saves its conclusions as findings, `F1`, `F2`, and so on, each with the answers that show it.

The agent writes the words of the report. Every number and every piece of code in it must appear in an answer that the same sentence cites. If one does not, Aïdi refuses the report and tells the agent what to fix. The last pages list every source.

This check compares text. It shows where a value came from. **It does not show that a sentence is true**, and it does not see a number written as a word. Read the report before you rely on it. The cover says "Not yet reviewed by a person" until you have confirmed every finding:

```text
aidi case status
aidi case finding review <finding id> --state confirmed
```

Then ask for the report again.

## In the case

`reports/1/`, `reports/2/`, and so on: the two PDFs, `report.json` with everything they show, and the template. They are read-only, and a new report never replaces an earlier one. With the fonts in `packages/reporting/fonts/`, `typst compile` draws the same PDF again.

A web address from the case is written as `hxxp://`, so that no PDF reader turns it into a link.
