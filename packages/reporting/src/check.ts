/** Holds a draft against the saved answers it cites (ADR 0018). */
import type { Finding, ToolRun } from "@aidi/core";
import type { Block, ReportDraft } from "./draft.ts";
import { parseInline } from "./inline.ts";
import { numbersIn, Outputs, unsupported } from "./support.ts";

/** What a report can cite: saved answers by label, and the findings of the case in order (F1, F2, ...). */
export interface Sources {
	readonly runs: ReadonlyMap<string, { readonly run: ToolRun; readonly text: string }>;
	readonly findings: readonly Finding[];
}

export interface DraftCheck {
	/** What the agent must fix, each with its place. Empty when the draft holds. */
	readonly problems: readonly string[];
	/** Every saved answer the draft rests on, in the order it is first cited. */
	readonly cited: readonly string[];
	/** Sentences and steps that cite nothing. They hold no number and no code. */
	readonly uncited: number;
	readonly statements: number;
}

export function findingAt(findings: readonly Finding[], label: string): Finding | undefined {
	return findings[Number(label.slice(1)) - 1];
}

/** The labels of the saved answers behind a finding. */
export function runsBehind(finding: Finding, { runs }: Sources): string[] {
	return [...runs].filter(([, { run }]) => finding.toolRuns.includes(run.id)).map(([label]) => label);
}

export function checkDraft(draft: ReportDraft, sources: Sources): DraftCheck {
	const problems: string[] = [];
	const cited = new Set<string>();
	let uncited = 0;
	let statements = 0;

	/** The outputs behind some labels. Unknown labels are problems. */
	const outputsOf = (labels: readonly string[], at: string): Outputs => {
		const texts = new Map<string, string>();
		const add = (label: string) => {
			const saved = sources.runs.get(label);
			if (!saved) return void problems.push(`${at}: there is no saved answer ${label}`);
			cited.add(label);
			texts.set(label, saved.text);
		};
		for (const label of labels) {
			if (label.startsWith("R")) {
				add(label);
				continue;
			}
			const finding = findingAt(sources.findings, label);
			if (!finding) problems.push(`${at}: there is no finding ${label}`);
			else if (finding.state === "disproved") problems.push(`${at}: a person has disproved ${label}`);
			else for (const run of runsBehind(finding, sources)) add(run);
		}
		return new Outputs(texts.values());
	};

	const report = (at: string, missing: readonly string[], labels: readonly string[]) => {
		if (missing.length === 0) return;
		const values = missing.map((value) => JSON.stringify(value)).join(", ");
		problems.push(
			labels.length === 0
				? `${at}: cite the saved answer that shows ${values}`
				: `${at}: ${values} not found in ${labels.join(", ")}`,
		);
	};

	const sentence = (text: string, at: string) => {
		const inline = parseInline(text);
		statements++;
		if (inline.cites.length === 0) uncited++;
		// A pointer to another part of this report is not a fact about the case.
		const runs = inline.runs.map((run) => (run.code ? run : { ...run, text: run.text.replace(/\bsections? \d+\b/gi, "") }));
		report(at, unsupported({ ...inline, runs }, outputsOf(inline.cites, at)), inline.cites);
	};

	const block = (part: Block, at: string) => {
		switch (part.kind) {
			case "text":
				return sentence(part.text, at);
			case "steps":
				return part.steps.forEach((step, index) => sentence(step, `${at}.steps[${index}]`));
			case "code": {
				const outputs = outputsOf([part.source], at);
				part.parts.forEach(({ lines, note }, index) => {
					const missing = lines.split("\n").filter((line) => line.trim().length > 0 && !outputs.holds(line));
					report(`${at}.parts[${index}].lines`, missing, [part.source]);
					if (note) report(`${at}.parts[${index}].note`, unsupported(parseInline(note), outputs), [part.source]);
				});
				return;
			}
			case "table": {
				const outputs = outputsOf([part.source], at);
				part.rows.forEach((row, index) => {
					const missing = row.flatMap((cell) => unsupported(parseInline(cell), outputs));
					report(`${at}.rows[${index}]`, missing, [part.source]);
				});
				return;
			}
			case "bars": {
				const outputs = outputsOf([part.source], at);
				part.bars.forEach(({ label, value, note }, index) => {
					const missing = [...unsupported(parseInline(label), outputs), ...unsupported(parseInline(note ?? ""), outputs)];
					if (!outputs.holdsNumber(String(value))) missing.push(String(value));
					report(`${at}.bars[${index}]`, missing, [part.source]);
				});
			}
		}
	};

	sentence(draft.lede, "lede");
	sentence(draft.what, "what");
	sentence(draft.worry, "worry");
	sentence(draft.action, "action");
	draft.sections.forEach((section, index) => {
		section.blocks.forEach((part, position) => block(part, `sections[${index}].blocks[${position}]`));
	});
	draft.actions.forEach((action, index) => sentence(action, `actions[${index}]`));
	sentence(draft.limits, "limits");
	if (!draft.yara) sentence(draft.noRule, "noRule");
	if (draft.closing) sentence(draft.closing, "closing");
	draft.marks.forEach(({ offset, length, label, source }, index) => {
		const outputs = outputsOf([source], `marks[${index}]`);
		const missing = [offset, length].filter(
			(value) => !outputs.holdsNumber(String(value)) && !outputs.holdsNumber(`0x${value.toString(16)}`),
		);
		report(`marks[${index}]`, [...missing.map(String), ...unsupported(parseInline(label), outputs)], [source]);
	});
	draft.indicators.forEach(({ value, source }, index) => {
		const outputs = outputsOf([source], `indicators[${index}]`);
		if (!outputs.holds(value)) report(`indicators[${index}]`, [value], [source]);
	});
	// Headings cannot cite, so a number in one must be in something the report cites anywhere.
	const all = new Outputs([...cited].map((label) => sources.runs.get(label)!.text));
	const uncitable: (readonly [at: string, text: string])[] = [
		["title", draft.title],
		...draft.sections.map(({ title }, index) => [`sections[${index}].title`, title] as const),
		// The strings of a rule are looked up in the file itself. These are the words around them.
		...(draft.yara
			? [
					["yara.description", draft.yara.description] as const,
					...draft.yara.variants.flatMap(({ label, strings }, index) => [
						[`yara.variants[${index}].label`, label] as const,
						...strings.map(({ why }, position) => [`yara.variants[${index}].strings[${position}].why`, why] as const),
					]),
				]
			: []),
	];
	for (const [at, text] of uncitable) {
		const missing = numbersIn(text).filter((word) => unsupported({ runs: [{ text: word }], cites: [] }, all).length > 0);
		if (missing.length > 0) {
			problems.push(`${at}: ${missing.map((word) => JSON.stringify(word)).join(", ")} not found in any cited answer`);
		}
	}
	return { problems, cited: [...cited], uncited, statements };
}
