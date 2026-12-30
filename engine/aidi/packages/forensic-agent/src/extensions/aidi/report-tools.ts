/**
 * The agent's `finding_add` and `report_write` tools, and `/report` (ADR 0018).
 *
 * The agent writes the words. `@aidi/reporting` refuses a number or a piece of
 * code that no cited answer shows, and `@aidi/tool-adapters` records the result
 * and draws the PDF. Nothing here decides what is true.
 */
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	buildReport,
	byteMap,
	COVER_ANSWER,
	COVER_LEDE,
	DraftError,
	FONTS_DIR,
	INDICATOR_KINDS,
	Outputs,
	parseDraft,
	parseInline,
	TEMPLATE_PATH,
	unsupported,
} from "@aidi/reporting";
import {
	addCitedFinding,
	CaseError,
	caseFileBytes,
	discoverTypst,
	drawPdf,
	evidenceBytes,
	evidenceNamed,
	latestReport,
	otherEvidence,
	readCase,
	readRunOutputs,
	reportSlug,
	saveReport,
} from "@aidi/tool-adapters";
import { VERSION } from "../../config.ts";
import type { CaseContext, CaseFolders } from "./case-folders.ts";
import { ok, stringParam, tool, type VmExtensionApi, type VmToolResult } from "./vm-tools.ts";

export const FINDING_TOOL = "finding_add";
export const REPORT_TOOL = "report_write";

const SETTINGS = "report.json";
const MAX_LISTED = 25;

type ReportContext = CaseContext & { readonly ui: CaseContext["ui"] };

export interface ReportExtensionApi extends Pick<VmExtensionApi, "registerTool"> {
	registerCommand(
		name: string,
		options: { description: string; handler: (args: string, ctx: ReportContext) => Promise<void> },
	): void;
}

/** What the tools need from the outside; replaced in tests. */
export interface ReportPort {
	discover: () => ReturnType<typeof discoverTypst>;
	draw: typeof drawPdf;
	open(path: string): void;
	now(): number;
	home: string;
}

const realPort: ReportPort = {
	discover: () => discoverTypst(),
	draw: drawPdf,
	open: (path) => {
		spawn("/usr/bin/open", [path], { stdio: "ignore", detached: true }).unref();
	},
	now: Date.now,
	home: homedir(),
};

/** The name the user wants on their reports, set with `/report by <name>`. */
function analystName(home: string): string | undefined {
	try {
		const settings = JSON.parse(readFileSync(join(home, ".aidi", SETTINGS), "utf8")) as Record<string, unknown>;
		return settings.schemaVersion === 1 && typeof settings.analyst === "string" ? settings.analyst : undefined;
	} catch {
		return undefined;
	}
}

function saveAnalystName(home: string, analyst: string): void {
	const folder = join(home, ".aidi");
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const temp = join(folder, `${SETTINGS}.${process.pid}.tmp`);
	writeFileSync(temp, `${JSON.stringify({ schemaVersion: 1, analyst }, null, "\t")}\n`, { mode: 0o600 });
	renameSync(temp, join(folder, SETTINGS));
}

function failed(text: string): VmToolResult {
	return { ...ok(text, {}), isError: true };
}

/** What the agent must fix. The list is cut, because a model that gets fifty problems fixes none. */
function refused(what: string, problems: readonly string[]): VmToolResult {
	const more = problems.length > MAX_LISTED ? [`and ${problems.length - MAX_LISTED} more`] : [];
	return failed(
		[
			`${what} Fix these and call the tool again:`,
			...problems.slice(0, MAX_LISTED).map((problem) => `- ${problem}`),
			...more.map((line) => `- ${line}`),
			"Use only values that a saved answer shows, exactly as it shows them, and cite that answer. If you worked a value out yourself, compute it with xonsh and cite the answer. Otherwise leave it out.",
		].join("\n"),
	);
}

const text = (description: string) => ({ type: "string", description });
const list = (items: object, description: string) => ({ type: "array", items, description });
const record = (properties: Readonly<Record<string, object>>, required: readonly string[]) => ({
	type: "object",
	properties,
	required,
	additionalProperties: false,
});
const SOURCE = text("Label of the saved answer that shows this, for example R5");

/** These three stand side by side on the cover, which is one page. */
const COVER = `Plain sentences, two or three, at most ${COVER_ANSWER} characters`;

const DRAFT = {
	title: text(
		'Two to four words that could be the title of a story about this file, such as "Dead on Arrival" for a program that crashes while its backdoor works. Never "Malware Analysis Report"',
	),
	lede: text(
		`One or two sentences under the title, at most ${COVER_LEDE} characters: what the file is and what is remarkable about it`,
	),
	file: text("The examined file, relative to the current folder"),
	marks: list(
		record(
			{
				offset: text("Where it starts in the file, decimal or 0x hexadecimal"),
				length: { type: "number", description: "Its length in bytes" },
				label: text("What it is, in a few words"),
				source: SOURCE,
			},
			["offset", "length", "label", "source"],
		),
		"Parts of the file to paint red in the picture on the cover: the harmful code, the hidden payload. Offsets in the file, not addresses in memory",
	),
	what: text(`Answer to: What is it? For someone who is not a specialist. ${COVER}`),
	worry: text(`Answer to: Should I worry? Start with yes, no, or it depends, then why. ${COVER}`),
	action: text(`Answer to: What do I do? The one thing that matters most; a list goes in actions. ${COVER}`),
	sections: list(
		record(
			{
				title: text('What happens, not the kind of analysis: "The call home", not "Dynamic analysis"'),
				blocks: list(
					record(
						{
							kind: { type: "string", enum: ["text", "steps", "code", "table", "bars"] },
							text: text("For text: one paragraph"),
							steps: list({ type: "string" }, "For steps: what happens, in order, one sentence or two each"),
							source: SOURCE,
							parts: list(
								record(
									{
										lines: text("Lines copied exactly from the source, joined with line breaks"),
										note: text("What these lines do, in plain words"),
										alarm: { type: "boolean", description: "True for the part that does the harm" },
									},
									["lines"],
								),
								"For code: groups of lines, each with its note",
							),
							columns: list({ type: "string" }, "For table: the headings, at most 6"),
							rows: list({ type: "array", items: { type: "string" } }, "For table: the cells of each row"),
							unit: text("For bars: what is measured, such as bytes"),
							bars: list(
								record(
									{
										label: text("What it is"),
										value: { type: "number" },
										note: text("A few words beside the bar"),
										alarm: { type: "boolean", description: "True to draw it red" },
									},
									["label", "value"],
								),
								"For bars: sizes to compare at a glance",
							),
						},
						["kind"],
					),
					"Paragraphs and figures. Introduce a figure with a sentence. code, table, and bars need source",
				),
			},
			["title", "blocks"],
		),
		"The story, three to six sections: what happens when it is opened, how it works, what it leaves behind",
	),
	actions: list(
		{ type: "string" },
		"What to do when someone finds this file, most urgent first. Empty for a harmless file",
	),
	indicators: list(
		record(
			{
				kind: { type: "string", enum: [...INDICATOR_KINDS] },
				value: text("Exactly as the source shows it"),
				source: SOURCE,
			},
			["kind", "value", "source"],
		),
		"What others can search for. The name, size, and hashes of the file itself are added for you",
	),
	techniques: list(
		record({ id: text("MITRE ATT&CK identifier, such as T1059.001"), name: text("Its name") }, ["id", "name"]),
		"Only techniques that a finding shows",
	),
	yara: record(
		{
			name: text("Letters, digits, and _, such as Linux_AllBark_Ransom"),
			description: text("What the rule finds, in one sentence"),
			variants: list(
				record(
					{
						label: text('Which form of the file, such as "as it arrives" or "unpacked"'),
						file: text("Where this form is: a file of the case, or working/<name> for one you unpacked there"),
						need: {
							type: "number",
							description: "How many of the strings must be there, at least 2 (default: all)",
						},
						strings: list(
							record(
								{
									name: text("One word"),
									text: text("The text to look for, exactly as it is in the file. Give text or hex"),
									hex: text("Or bytes, such as 68 31 ?? 6F, with ?? for bytes that change, such as addresses"),
									wide: { type: "boolean", description: "True when the text has two bytes per character" },
									why: text("Why this string gives the file away"),
								},
								["name", "why"],
							),
							"Two to six strings",
						),
					},
					["label", "file", "strings"],
				),
				"One for each form of the file. A packed file needs one for the packed and one for the unpacked form",
			),
		},
		["name", "description", "variants"],
	),
	noRule: text("Only when a rule makes no sense, such as for an ordinary harmless file: the reason, for the reader"),
	limits: text("What you did not prove, did not run, could not read, or only suppose. Required, and honest"),
	closing: text("Optional last line, short, in the voice of the report"),
};

const REPORT_DESCRIPTION = `Write the report of an examination. Aïdi checks it, draws it as a PDF with one fixed design, and saves it in the case. The design, the picture of the file, its hashes, and the list of sources are made for you: you write only the words.

Citations: end a sentence or a step with the answers that show it, such as [R5], [R2, R7], or a finding, [F1]. Every number and everything in \`backticks\` must appear in an answer that the same text cites, exactly as shown there. Aïdi compares them and refuses the report otherwise. A sentence without numbers or code may go without a citation, but then it must be your judgement and sound like it.

YARA: suggest a rule that finds this file elsewhere, in \`yara\`. You choose the strings; Aïdi writes the rule and refuses a string that is not in the file. Choose what the author made and would have to change on purpose: a message, a server name, an odd constant, a few bytes of their own code. Never what a compiler, a library, or the system puts in every program. If the file is packed, unpack it with xonsh into the working folder and cover both forms. Clean files in the case folder show false alarms.

Markup: \`code\` for names, addresses, and commands from the file; **bold** for the few words that matter most. Nothing else.

Voice:
- Write for a curious person who is not a specialist, then go deeper. First what it does, then how.
- Short sentences. Plain words. Give the technical name once and say what it means.
- Tell it as a story with a file in it: what it pretends to be, what it does instead, where it fails.
- Dry humour is welcome when it is true. Never at the expense of a victim.
- Say "I" for what you did. Say plainly what you did not prove.
- No filler, no sales talk, no "comprehensive", no "in conclusion", no emojis.`;

/** Added to the system prompt while the report tool is on and the folder is a case. */
export const REPORT_PROMPT = `Aïdi saves the answer of every tool that looks at the case and shows its label at the end, such as "Saved as R5". Labels are how findings and reports point to what was seen.

When you have finished examining a file, for example to say whether it is malware, finish the work without being asked:
1. Save each conclusion with \`${FINDING_TOOL}\`, with the labels that show it.
2. Write the report with \`${REPORT_TOOL}\`. If it is refused, fix what it lists and call it again.
3. Report back in at most six short lines: what the file is, whether to worry, the one thing that matters most, what you did not prove, and that \`/report\` opens the PDF. Do not repeat the report in the chat.

Do not do this for a quick question, or when the user does not want a report. Never say that a report exists before \`${REPORT_TOOL}\` says so.`;

export class Reports {
	private readonly cases: CaseFolders;
	private readonly port: ReportPort;

	constructor(cases: CaseFolders, port: ReportPort = realPort) {
		this.cases = cases;
		this.port = port;
	}

	async addFinding(params: unknown, ctx: CaseContext): Promise<VmToolResult> {
		const caseDir = await this.cases.caseDir(ctx);
		if (!caseDir) return failed("Not saved: the current folder is not a case.");
		const { from, confidence, limitations } = (params ?? {}) as Record<string, unknown>;
		const strings = (value: unknown) =>
			Array.isArray(value) && value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
		const cites = strings(from);
		const limits = strings(limitations ?? []);
		if (!cites || cites.length === 0)
			return failed("Not saved: from must list the answers that show it, such as R5.");
		if (!limits) return failed("Not saved: limitations must be a list of sentences.");
		if (confidence !== "low" && confidence !== "medium" && confidence !== "high") {
			return failed("Not saved: confidence must be low, medium, or high.");
		}
		const claim = stringParam(params, "claim");
		const answers = readRunOutputs(caseDir, new Set(cites));
		const missing = unsupported(parseInline(claim), new Outputs([...answers.values()].map((answer) => answer.text)));
		if (missing.length > 0) {
			const values = missing.map((value) => JSON.stringify(value)).join(", ");
			return refused("The finding was not saved.", [`claim: ${values} not found in ${cites.join(", ")}`]);
		}
		const { label } = await addCitedFinding(caseDir, {
			file: stringParam(params, "file"),
			claim,
			confidence,
			cites,
			limitations: limits,
		});
		return ok(`Saved as ${label}. Cite it as [${label}]. Only a person can confirm it.`, { finding: label });
	}

	async write(params: unknown, ctx: CaseContext, signal: AbortSignal | undefined): Promise<VmToolResult> {
		const caseDir = await this.cases.caseDir(ctx);
		if (!caseDir) return failed("Not written: the current folder is not a case.");
		// First, so that the agent does not polish a report that cannot be drawn.
		const found = this.port.discover();
		if (!found.ok) return failed(`Not written: ${found.reason}. Tell the user; you cannot install it.`);
		const draft = parseDraft(params);
		const store = readCase(caseDir);
		const evidence = evidenceNamed(store, caseDir, draft.file);
		const bytes = evidenceBytes(caseDir, evidence);
		const writtenAt = this.port.now();
		const data = buildReport({
			draft,
			sources: { runs: readRunOutputs(caseDir), findings: store.listFindings() },
			evidence,
			map: bytes ? byteMap(bytes, draft.marks) : undefined,
			fileOf: (name) => caseFileBytes(caseDir, name),
			others: otherEvidence(caseDir, evidence),
			analyst: analystName(this.port.home),
			model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
			aidiVersion: VERSION,
			writtenAt,
		});
		const slug = reportSlug(draft.title);
		const details = { title: draft.title, evidence: evidence.id, typst: found.installation.version };
		const folder = await saveReport(caseDir, details, async (building) => {
			writeFileSync(join(building, "report.json"), `${JSON.stringify(data, null, "\t")}\n`);
			if (data.yara) writeFileSync(join(building, `${slug}.yar`), data.yara.text);
			copyFileSync(TEMPLATE_PATH, join(building, "report.typ"));
			for (const [theme, output] of [
				["dark", `${slug}.pdf`],
				["light", `${slug}-print.pdf`],
			] as const) {
				await this.port.draw(found.installation, {
					folder: building,
					template: "report.typ",
					output,
					fontsDir: FONTS_DIR,
					inputs: { theme },
					writtenAt,
					signal,
				});
			}
		});
		return ok(
			[
				"The report is written and every number in it was found in the answer it cites.",
				`For the screen: ${join(folder, `${slug}.pdf`)}`,
				`For paper: ${join(folder, `${slug}-print.pdf`)}`,
				...(data.yara ? [`YARA rule: ${join(folder, `${slug}.yar`)}`] : []),
				"Tell the user in a few lines what you found and what you did not prove, and that /report opens it.",
			].join("\n"),
			{ folder, title: draft.title },
		);
	}

	/** `/report`, `/report print`, and `/report by <name>`. */
	async command(args: string, ctx: ReportContext): Promise<void> {
		const wanted = args.trim();
		const by = /^by\s+(.+)$/.exec(wanted);
		if (by) {
			const name = by[1]!.trim().slice(0, 100);
			saveAnalystName(this.port.home, name);
			ctx.ui.notify(`New reports will name ${name}.`, "info");
			return;
		}
		if (wanted !== "" && wanted !== "print") {
			ctx.ui.notify("Use /report, /report print, or /report by <your name>.", "warning");
			return;
		}
		const caseDir = await this.cases.caseDir(ctx);
		const latest = caseDir ? latestReport(caseDir) : undefined;
		if (!latest) {
			ctx.ui.notify("This case has no report yet. Ask for one, or let the agent finish an examination.", "info");
			return;
		}
		this.port.open(wanted === "print" ? latest.print : latest.screen);
	}
}

export function registerReportTools(pi: ReportExtensionApi, reports: Reports): void {
	const run = async (work: () => Promise<VmToolResult>): Promise<VmToolResult> => {
		try {
			return await work();
		} catch (error) {
			if (error instanceof DraftError) return refused("The report was not written.", error.problems);
			if (error instanceof CaseError || error instanceof Error) return failed(`Not saved: ${error.message}`);
			throw error;
		}
	};
	const unused = async () => failed("Not run.");
	pi.registerTool({
		...tool(
			FINDING_TOOL,
			"Save a conclusion about a file, with the answers that show it",
			`Save one conclusion in the case, such as "It connects to \`evil.example\` on port 4444". Cite the saved answers (R1, R2, ...) that show it. Every number and everything in \`backticks\` must appear in them, exactly as shown there; otherwise it is refused.

A finding is what you conclude, not each thing you saw. It is recorded as not reviewed: only a person can confirm it. State what would make it wrong in limitations.`,
			{
				file: text("The file it is about, relative to the current folder"),
				claim: text("One or two sentences"),
				from: list({ type: "string" }, 'Labels of the saved answers that show it, such as ["R2", "R5"]'),
				confidence: { type: "string", enum: ["low", "medium", "high"] },
				limitations: list({ type: "string" }, "What was not checked, or another explanation"),
			},
			["file", "claim", "from", "confidence"],
			unused,
		),
		execute: (_id, params, _signal, _onUpdate, ctx) => run(() => reports.addFinding(params, ctx as CaseContext)),
	});
	pi.registerTool({
		...tool(
			REPORT_TOOL,
			"Write the report of an examination; Aïdi checks its numbers and draws the PDF",
			REPORT_DESCRIPTION,
			DRAFT,
			["title", "lede", "file", "what", "worry", "action", "sections", "limits"],
			unused,
		),
		execute: (_id, params, signal, _onUpdate, ctx) => run(() => reports.write(params, ctx as CaseContext, signal)),
	});
	pi.registerCommand("report", {
		description: "Open the newest report of this case (print: the white one; by <name>: who it names)",
		handler: (args, ctx) => reports.command(args, ctx),
	});
}
