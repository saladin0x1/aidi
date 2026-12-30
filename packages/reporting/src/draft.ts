/**
 * What the agent hands in: the words of a report in a fixed structure. It is
 * model output, so it is unknown data until `parseDraft` has checked its shape.
 */
import type { MapMark } from "./byte-map.ts";
import type { YaraDraft, YaraString } from "./yara.ts";

export type Block =
	| { readonly kind: "text"; readonly text: string }
	/** Something that happens in an order. */
	| { readonly kind: "steps"; readonly steps: readonly string[] }
	/** Lines copied from an output, in groups, each with a note in plain words. */
	| { readonly kind: "code"; readonly source: string; readonly parts: readonly CodePart[] }
	| { readonly kind: "table"; readonly source: string; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
	/** Sizes to compare at a glance. */
	| { readonly kind: "bars"; readonly source: string; readonly unit: string; readonly bars: readonly Bar[] };

export interface CodePart {
	readonly lines: string;
	readonly note?: string;
	/** The part that does the harm; drawn in red. */
	readonly alarm?: boolean;
}

export interface Bar {
	readonly label: string;
	readonly value: number;
	readonly note?: string;
	readonly alarm?: boolean;
}

export const INDICATOR_KINDS = [
	"file",
	"path",
	"sha256",
	"sha1",
	"md5",
	"domain",
	"url",
	"ip",
	"port",
	"email",
	"command",
	"registry",
	"mutex",
	"other",
] as const;

export interface Indicator {
	readonly kind: (typeof INDICATOR_KINDS)[number];
	readonly value: string;
	readonly source: string;
}

export interface ReportDraft {
	readonly title: string;
	/** One or two sentences under the title. */
	readonly lede: string;
	/** The examined file, by the name it has in the case. */
	readonly file: string;
	/** Parts of the file to paint red on the cover. */
	readonly marks: readonly (MapMark & { readonly source: string })[];
	readonly what: string;
	readonly worry: string;
	readonly action: string;
	readonly sections: readonly { readonly title: string; readonly blocks: readonly Block[] }[];
	readonly actions: readonly string[];
	readonly indicators: readonly Indicator[];
	readonly techniques: readonly { readonly id: string; readonly name: string }[];
	/** The rule to find this file elsewhere, or why there is none. A report needs one of the two. */
	readonly yara: YaraDraft | undefined;
	readonly noRule: string;
	/** What was not proved. A report without it is refused. */
	readonly limits: string;
	readonly closing: string;
}

/** Problems with a draft, each with the place it is in. The message is for the agent. */
export class DraftError extends Error {
	readonly problems: readonly string[];

	constructor(problems: readonly string[]) {
		super(problems.join("\n"));
		this.name = "DraftError";
		this.problems = problems;
	}
}

const MAX_TEXT = 2000;
/** The cover is one page. More than this under the title, or in one of its three answers, runs over it. */
export const COVER_LEDE = 240;
export const COVER_ANSWER = 260;
const MAX_ITEMS = 40;

type Fields = Readonly<Record<string, unknown>>;

/** Reads the parts of a draft and collects every problem, so that the agent can fix them in one go. */
class Reader {
	readonly problems: string[] = [];

	object(value: unknown, at: string): Fields {
		if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Fields;
		this.problems.push(`${at} must be an object`);
		return {};
	}

	text(value: unknown, at: string, options: { readonly optional?: boolean; readonly max?: number } = {}): string {
		if (value === undefined && options.optional) return "";
		if (typeof value !== "string" || (!options.optional && value.trim().length === 0)) {
			this.problems.push(`${at} must be a non-empty text`);
			return "";
		}
		const max = options.max ?? MAX_TEXT;
		if (value.length > max) this.problems.push(`${at} is longer than ${max} characters`);
		return value.trim();
	}

	/** A text for the reader. A model that means a list sometimes writes one into it, brackets and quotes included. */
	prose(value: unknown, at: string, options: { readonly optional?: boolean; readonly max?: number } = {}): string {
		const text = this.text(value, at, options);
		if (/^\[\s*"[^]*"\s*\]$/.test(text)) this.problems.push(`${at} is a list in brackets; write plain sentences`);
		return text;
	}

	list<T>(value: unknown, at: string, read: (item: unknown, at: string) => T, required = false): T[] {
		if (value === undefined && !required) return [];
		if (!Array.isArray(value) || (required && value.length === 0)) {
			this.problems.push(`${at} must be a${required ? " non-empty" : ""} list`);
			return [];
		}
		if (value.length > MAX_ITEMS) this.problems.push(`${at} has more than ${MAX_ITEMS} entries`);
		return value.slice(0, MAX_ITEMS).map((item, index) => read(item, `${at}[${index}]`));
	}

	source(value: unknown, at: string): string {
		if (typeof value === "string" && /^R[1-9]\d*$/.test(value.trim())) return value.trim();
		this.problems.push(`${at} must be the label of one saved answer, for example R5`);
		return "";
	}

	/** Decimal or hexadecimal, as an output shows it. */
	count(value: unknown, at: string): number {
		const number = typeof value === "string" && /^(0x[0-9a-f]+|\d+)$/i.test(value) ? Number(value) : value;
		if (typeof number === "number" && Number.isSafeInteger(number) && number >= 0) return number;
		this.problems.push(`${at} must be a whole number`);
		return 0;
	}
}

function readBlock(reader: Reader, value: unknown, at: string): Block {
	const block = reader.object(value, at);
	switch (block.kind) {
		case "text":
			return { kind: "text", text: reader.prose(block.text, `${at}.text`) };
		case "steps":
			return { kind: "steps", steps: reader.list(block.steps, `${at}.steps`, (step, where) => reader.prose(step, where), true) };
		case "code":
			return {
				kind: "code",
				source: reader.source(block.source, `${at}.source`),
				parts: reader.list(
					block.parts,
					`${at}.parts`,
					(value, where) => {
						const part = reader.object(value, where);
						const note = reader.text(part.note, `${where}.note`, { optional: true, max: 400 });
						// Not trimmed: the first line may be indented.
						const lines = typeof part.lines === "string" ? part.lines.replace(/\s+$/, "") : "";
						reader.text(part.lines, `${where}.lines`, { max: 6000 });
						return { lines, ...(note ? { note } : {}), ...(part.alarm === true ? { alarm: true } : {}) };
					},
					true,
				),
			};
		case "table": {
			const columns = reader.list(block.columns, `${at}.columns`, (cell, where) => reader.text(cell, where, { max: 60 }), true);
			const rows = reader.list(
				block.rows,
				`${at}.rows`,
				(row, where) => reader.list(row, where, (cell, place) => reader.text(cell, place, { optional: true, max: 400 }), true),
				true,
			);
			rows.forEach((row, index) => {
				if (row.length !== columns.length) reader.problems.push(`${at}.rows[${index}] must have ${columns.length} cells`);
			});
			if (columns.length > 6) reader.problems.push(`${at} has more than 6 columns, which do not fit on a page`);
			return { kind: "table", source: reader.source(block.source, `${at}.source`), columns, rows };
		}
		case "bars":
			return {
				kind: "bars",
				source: reader.source(block.source, `${at}.source`),
				unit: reader.text(block.unit, `${at}.unit`, { max: 30 }),
				bars: reader.list(
					block.bars,
					`${at}.bars`,
					(value, where) => {
						const bar = reader.object(value, where);
						const note = reader.text(bar.note, `${where}.note`, { optional: true, max: 120 });
						if (typeof bar.value !== "number" || !Number.isFinite(bar.value) || bar.value < 0) {
							reader.problems.push(`${where}.value must be a number from 0 up`);
						}
						return {
							label: reader.text(bar.label, `${where}.label`, { max: 60 }),
							value: Number(bar.value) || 0,
							...(note ? { note } : {}),
							...(bar.alarm === true ? { alarm: true } : {}),
						};
					},
					true,
				),
			};
		default:
			reader.problems.push(`${at}.kind must be text, steps, code, table, or bars`);
			return { kind: "text", text: "" };
	}
}

function readRule(reader: Reader, value: unknown): YaraDraft {
	const rule = reader.object(value, "yara");
	const variants = reader.list(
		rule.variants,
		"yara.variants",
		(value, at) => {
			const variant = reader.object(value, at);
			const strings = reader.list(
				variant.strings,
				`${at}.strings`,
				(value, where): YaraString => {
					const string = reader.object(value, where);
					return {
						name: reader.text(string.name, `${where}.name`, { max: 41 }),
						// Not trimmed: a space can be part of what is looked for.
						...(typeof string.text === "string" && string.text !== "" ? { text: string.text.slice(0, 500) } : {}),
						...(typeof string.hex === "string" && string.hex !== "" ? { hex: string.hex.slice(0, 1500) } : {}),
						...(string.wide === true ? { wide: true } : {}),
						why: reader.text(string.why, `${where}.why`, { max: 200 }),
					};
				},
				true,
			);
			return {
				label: reader.text(variant.label, `${at}.label`, { max: 60 }),
				file: reader.text(variant.file, `${at}.file`, { max: 1000 }),
				need: variant.need === undefined ? strings.length : reader.count(variant.need, `${at}.need`),
				strings,
			};
		},
		true,
	);
	if (variants.length > 4) reader.problems.push("yara.variants has more than 4 entries");
	return {
		name: reader.text(rule.name, "yara.name", { max: 100 }),
		description: reader.text(rule.description, "yara.description", { max: 200 }),
		variants,
	};
}

/** Checks the shape of a draft. Throws a `DraftError` that lists every problem. */
export function parseDraft(value: unknown): ReportDraft {
	const reader = new Reader();
	const draft = reader.object(value, "the draft");
	const parsed: ReportDraft = {
		title: reader.text(draft.title, "title", { max: 80 }),
		lede: reader.prose(draft.lede, "lede", { max: COVER_LEDE }),
		file: reader.text(draft.file, "file", { max: 1000 }),
		marks: reader.list(draft.marks, "marks", (value, at) => {
			const mark = reader.object(value, at);
			const length = reader.count(mark.length, `${at}.length`);
			if (length === 0) reader.problems.push(`${at}.length must be above 0`);
			return {
				offset: reader.count(mark.offset, `${at}.offset`),
				length,
				label: reader.text(mark.label, `${at}.label`, { max: 80 }),
				source: reader.source(mark.source, `${at}.source`),
			};
		}),
		what: reader.prose(draft.what, "what", { max: COVER_ANSWER }),
		worry: reader.prose(draft.worry, "worry", { max: COVER_ANSWER }),
		action: reader.prose(draft.action, "action", { max: COVER_ANSWER }),
		sections: reader.list(
			draft.sections,
			"sections",
			(value, at) => {
				const section = reader.object(value, at);
				return {
					title: reader.text(section.title, `${at}.title`, { max: 60 }),
					blocks: reader.list(section.blocks, `${at}.blocks`, (block, where) => readBlock(reader, block, where), true),
				};
			},
			true,
		),
		actions: reader.list(draft.actions, "actions", (action, at) => reader.prose(action, at, { max: 500 })),
		indicators: reader.list(draft.indicators, "indicators", (value, at) => {
			const indicator = reader.object(value, at);
			const kind = INDICATOR_KINDS.find((known) => known === indicator.kind);
			if (!kind) reader.problems.push(`${at}.kind must be one of ${INDICATOR_KINDS.join(", ")}`);
			return {
				kind: kind ?? "other",
				value: reader.text(indicator.value, `${at}.value`, { max: 1000 }),
				source: reader.source(indicator.source, `${at}.source`),
			};
		}),
		techniques: reader.list(draft.techniques, "techniques", (value, at) => {
			const technique = reader.object(value, at);
			const id = reader.text(technique.id, `${at}.id`, { max: 12 });
			if (id && !/^T\d{4}(\.\d{3})?$/.test(id)) reader.problems.push(`${at}.id must look like T1059 or T1059.001`);
			return { id, name: reader.text(technique.name, `${at}.name`, { max: 80 }) };
		}),
		yara: draft.yara === undefined || draft.yara === null ? undefined : readRule(reader, draft.yara),
		noRule: reader.prose(draft.noRule, "noRule", { optional: true, max: 400 }),
		limits: reader.prose(draft.limits, "limits"),
		closing: reader.prose(draft.closing, "closing", { optional: true, max: 200 }),
	};
	if (!parsed.yara && !parsed.noRule) {
		reader.problems.push("yara: suggest a rule that finds this file elsewhere, or say in noRule why there is none");
	}
	if (reader.problems.length > 0) throw new DraftError(reader.problems);
	return parsed;
}
