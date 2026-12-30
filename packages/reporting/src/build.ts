/**
 * Turns a checked draft and the case's records into the data of the page
 * template. Pure: the same input gives the same data, byte for byte.
 */
import type { EvidenceItem, ToolRun } from "@aidi/core";
import type { ByteMap } from "./byte-map.ts";
import { checkDraft, runsBehind, type Sources } from "./check.ts";
import { type Block, DraftError, type Indicator, type ReportDraft } from "./draft.ts";
import { parseInline, visible } from "./inline.ts";

export interface ReportInput {
	readonly draft: ReportDraft;
	readonly sources: Sources;
	readonly evidence: EvidenceItem;
	readonly map?: ByteMap | undefined;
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
function defang(value: string): string {
	return value.replace(/^http/i, "hxxp").replace(/\[\.\]/g, ".").replace(/\./g, "[.]");
}

/** 1512960 as 1,512,960. Digits after a point stay together. */
function grouped(value: number): string {
	const [whole, rest] = String(value).split(".");
	return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (rest === undefined ? "" : `.${rest}`);
}

/** What a run looked at, in one line: the command, the file, or the first line of code. */
export function describeRun({ tool, args }: ToolRun): string {
	const { command, code, file, path, pattern, task, vm } = args;
	const target = [command, code, path ?? file, task, vm].find((value) => typeof value === "string" && value.length > 0);
	const text = [tool.name === "grep" || tool.name === "find" ? pattern : undefined, target]
		.filter((value) => typeof value === "string")
		.join(" in ");
	const lines = visible(text).split("\n").filter((line) => line.trim().length > 0);
	const first = (lines[0] ?? "").slice(0, 160);
	return lines.length > 1 || (lines[0] ?? "").length > 160 ? `${first} ...` : first;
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
	if (check.problems.length + outside.length > 0) throw new DraftError([...check.problems, ...outside]);

	const cited = [...check.cited].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
	const findings = sources.findings
		.map((finding, index) => ({ finding, label: `F${index + 1}`, runs: runsBehind(finding, sources) }))
		.filter(({ finding }) => finding.state !== "disproved");
	return {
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
		written: new Date(input.writtenAt).toISOString().slice(0, 10),
	};
}

export type ReportData = ReturnType<typeof buildReport>;
