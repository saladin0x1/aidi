/**
 * Turns a checked draft and the case's records into the data of the page
 * template. Pure: the same input gives the same data, byte for byte.
 */
import type { EvidenceItem, ToolRun } from "@aidi/core";
import type { ByteMap } from "./byte-map.ts";
import { checkDraft, runsBehind, type Sources } from "./check.ts";
import { type Block, DraftError, type Indicator, type ReportDraft } from "./draft.ts";
import { parseInline, visible } from "./inline.ts";
import { checkRule } from "./yara.ts";

export interface ReportInput {
	readonly draft: ReportDraft;
	readonly sources: Sources;
	readonly evidence: EvidenceItem;
	readonly map?: ByteMap | undefined;
	/** The bytes of a file of the case, for the check of the YARA rule. Throws when there is no such file. */
	readonly fileOf: (name: string) => Uint8Array;
	/** The other files of the case, to see whether the rule matches them too. */
	readonly others?: Iterable<{ readonly name: string; readonly bytes: Uint8Array }>;
	/** The person the report is for or by, as they want to be named. */
	readonly analyst?: string | undefined;
	/** The language model that wrote the words. */
	readonly model?: string | undefined;
	readonly aidiVersion: string;
	/** When the report was written, in milliseconds. Kept in the data, so drawing it again changes nothing. */
	readonly writtenAt: number;
}

const DEFANGED: ReadonlySet<Indicator["kind"]> = new Set(["domain", "url", "ip", "email"]);

/** Written so that nobody opens it by a click. */
const defang = (value: string) => value.replace(/\[\.\]/g, ".").replace(/\./g, "[.]");

/** Some PDF readers turn any web address into a link, so none is left whole, not even in quoted lines. */
function withoutLinks<T>(value: T): T {
	if (typeof value === "string") return value.replace(/\bhttp(s?):\/\//gi, "hxxp$1://") as T;
	if (Array.isArray(value)) return value.map(withoutLinks) as T;
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, withoutLinks(each)])) as T;
}

/** 1512960 as 1,512,960. Digits after a point stay together. */
function grouped(value: number): string {
	const [whole, rest] = String(value).split(".");
	return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (rest === undefined ? "" : `.${rest}`);
}

/** What a run looked at, in one line: the command, the file, or the first line of code that does something. */
export function describeRun({ tool, args }: ToolRun): string {
	const { command, code, file, path, pattern, task, vm } = args;
	const target = [command, code, path ?? file, task, vm].find((value) => typeof value === "string" && value.length > 0);
	const text = [tool.name === "grep" || tool.name === "find" ? pattern : undefined, target]
		.filter((value) => typeof value === "string")
		.join(" in ");
	const lines = visible(text).split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
	const telling = lines.find((line) => !/^(import|from) |^#/.test(line)) ?? lines[0] ?? "";
	return lines.length > 1 || telling.length > 160 ? `${telling.slice(0, 160)} ...` : telling;
}

function buildBlock(block: Block) {
	switch (block.kind) {
		case "text":
			return { ...parseInline(block.text), kind: block.kind };
		case "steps":
			return { kind: block.kind, steps: block.steps.map(parseInline) };
		case "code":
			return {
				kind: block.kind,
				source: block.source,
				parts: block.parts.map(({ lines, note, alarm }) => ({
					lines: visible(lines).replaceAll("\t", "    "),
					note: note ? parseInline(note) : null,
					alarm: alarm === true,
				})),
			};
		case "table":
			return { kind: block.kind, source: block.source, columns: block.columns.map(visible), rows: block.rows.map((row) => row.map(parseInline)) };
		case "bars":
			return {
				kind: block.kind,
				source: block.source,
				unit: visible(block.unit),
				most: Math.max(...block.bars.map(({ value }) => value), 1),
				bars: block.bars.map(({ label, value, note, alarm }) => ({
					label: parseInline(label),
					value,
					shown: grouped(value),
					note: parseInline(note ?? ""),
					alarm: alarm === true,
				})),
			};
	}
}

/** The data of a report. Throws a `DraftError` when the draft claims what its sources do not hold. */
export function buildReport(input: ReportInput) {
	const { draft, sources, evidence, map } = input;
	const check = checkDraft(draft, sources);
	const size = evidence.sizeBytes ?? 0;
	const outside = draft.marks.flatMap(({ offset, length }, index) =>
		offset + length > size ? [`marks[${index}] ends after the last byte of the file (${size} bytes)`] : [],
	);
	const written = new Date(input.writtenAt).toISOString().slice(0, 10);
	const { rule, problems: inRule } = draft.yara
		? checkRule(
				draft.yara,
				{ sha256: evidence.hashes.sha256, author: input.analyst ? `${input.analyst}, with Aïdi` : "Aïdi", date: written },
				input.fileOf,
			)
		: { rule: undefined, problems: [] };
	const problems = [...check.problems, ...outside, ...inRule];
	if (problems.length > 0) throw new DraftError(problems);
	const others = rule ? [...(input.others ?? [])].map(({ name, bytes }) => ({ name: visible(name), hit: rule.matches(bytes) })) : [];

	const findings = sources.findings
		.map((finding, index) => ({ finding, label: `F${index + 1}`, runs: runsBehind(finding, sources) }))
		.filter(({ finding }) => finding.state !== "disproved");
	// Every finding is listed, also one that no sentence cites, and each points to its answers.
	const cited = [...new Set([...check.cited, ...findings.flatMap(({ runs }) => runs)])].sort(
		(a, b) => Number(a.slice(1)) - Number(b.slice(1)),
	);
	return withoutLinks({
		schemaVersion: 1,
		title: visible(draft.title),
		lede: parseInline(draft.lede),
		file: { name: visible(draft.file), size: grouped(size), sha256: evidence.hashes.sha256, md5: evidence.hashes.md5 ?? null },
		map: map
			? {
					columns: map.columns,
					squares: map.squares,
					marked: map.marked,
					perSquare: grouped(map.bytesPerSquare),
					marks: draft.marks.map(({ length, label }) => ({ label: parseInline(label), length: grouped(length) })),
				}
			: null,
		what: parseInline(draft.what),
		worry: parseInline(draft.worry),
		action: parseInline(draft.action),
		sections: draft.sections.map(({ title, blocks }) => ({ title: visible(title), blocks: blocks.map(buildBlock) })),
		actions: draft.actions.map(parseInline),
		indicators: draft.indicators.map(({ kind, value }) => ({ kind, value: visible(DEFANGED.has(kind) ? defang(value) : value) })),
		techniques: draft.techniques.map(({ id, name }) => ({ id, name: visible(name) })),
		yara: rule
			? {
					text: rule.text,
					files: draft.yara!.variants.map(({ file }) => visible(file)),
					others: others.length,
					hits: others.filter(({ hit }) => hit).map(({ name }) => name),
				}
			: null,
		noRule: rule ? null : parseInline(draft.noRule),
		limits: parseInline(draft.limits),
		closing: draft.closing ? parseInline(draft.closing) : null,
		findings: findings.map(({ finding, label, runs }) => ({
			label,
			claim: parseInline(finding.claim),
			state: finding.state,
			confidence: finding.confidence,
			limitations: finding.limitations.map(visible),
			runs,
		})),
		receipts: cited.map((label) => {
			const { run } = sources.runs.get(label)!;
			return {
				label,
				tool: `${run.tool.name} ${run.tool.version}`,
				what: describeRun(run),
				status: run.status,
				sha256: run.output?.sha256 ?? "",
				at: new Date(run.startedAt.epochMs).toISOString().replace("T", " ").slice(0, 19),
			};
		}),
		uncited: check.uncited,
		statements: check.statements,
		analyst: input.analyst ? visible(input.analyst) : null,
		model: input.model ? visible(input.model) : null,
		aidi: input.aidiVersion,
		written,
	});
}

export type ReportData = ReturnType<typeof buildReport>;
