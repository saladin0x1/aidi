/**
 * The case of the session's folder (ADR 0009).
 *
 * The first time Aïdi starts in a folder it asks whether the folder is a case.
 * From then on, a file of that folder is hashed and frozen before `read`,
 * `grep`, or `xonsh` sees its contents, and the tool gets the frozen copy. The
 * permission gate calls this module before those tools run; nothing else may
 * open the folder's files for the agent.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import {
	CaseError,
	CaseEvidence,
	CaseHome,
	type CaseLocation,
	EVIDENCE_LIMITS,
	type EvidenceLimits,
	type EvidenceSurvey,
	type RegisterOptions,
} from "@aidi/tool-adapters";
import { getAgentDir, getDocsPath, getExamplesPath, getPackageDir, getReadmePath, VERSION } from "../../config.ts";
import type { ExtensionContext } from "../../core/extensions/types.ts";
import { resolveReadPath, resolveToCwd } from "../../core/tools/path-utils.ts";
import { sanitizeGuestLine } from "./vm-panel.ts";
import { caseEvidencePaths, type XonshPlace } from "./xonsh-tool.ts";

const STATUS = "aidi-evidence";
const YES = "Yes, use this folder as a case";
const SAME = "Yes, it is the same folder";
const EARLIER = "Continue the earlier case with this folder";
const NEW = "Make a new case for this folder";
const NO = "No, do not read files here";
const TOOL = { name: "aidi-register", version: VERSION };
const LISTED = 5;

/** What the gate's calls carry. Everything but `ui` may be missing in tests. */
export interface CaseContext {
	readonly ui: Pick<ExtensionContext["ui"], "select" | "notify"> & Partial<Pick<ExtensionContext["ui"], "setStatus">>;
	readonly cwd?: string;
	readonly hasUI?: boolean;
	readonly model?: { readonly provider: string; readonly id: string } | undefined;
	readonly signal?: AbortSignal | undefined;
}

type CaseState =
	| { readonly kind: "case"; readonly evidence: CaseEvidence }
	/** The earlier layout: the folder holds its own records, and evidence is registered by hand. */
	| { readonly kind: "own"; readonly caseDir: string }
	| { readonly kind: "closed"; readonly folder: string; readonly reason: string };

/** What must happen before a tool may open files. */
export type ContentPlan =
	/** Not a file of the case folder. */
	| { readonly kind: "pass" }
	| { readonly kind: "refuse"; readonly reason: string }
	| {
			readonly kind: "register";
			/** Set when so much would be registered that the user decides. */
			readonly question?: string;
			/** Registers the files. Returns why the tool may not run, if it may not. */
			readonly commit: (toolCallId: string | undefined) => Promise<string | undefined>;
	  };

export type ReadPlan =
	| Exclude<ContentPlan, { kind: "register" }>
	| (Extract<ContentPlan, { kind: "register" }> & { readonly path: string; readonly caseDir: string });
export type ShellPlan =
	| Extract<ContentPlan, { kind: "refuse" }>
	| (Extract<ContentPlan, { kind: "register" }> & { readonly place: XonshPlace });

/** Where a built-in tool wants to look: freely, after a question about the real path, or not at all. */
export type Reach =
	| { readonly kind: "open" }
	| { readonly kind: "never" }
	| { readonly kind: "ask"; readonly path: string };

const PASS = { kind: "pass" } as const;
const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}${sep}`);
const clean = (text: string) => sanitizeGuestLine(text, 200);

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} bytes`;
	const [divisor, unit] =
		bytes < 1024 ** 2 ? [1024, "KiB"] : bytes < 1024 ** 3 ? [1024 ** 2, "MiB"] : [1024 ** 3, "GiB"];
	return `${(bytes / Number(divisor)).toFixed(1)} ${unit}`;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** The canonical path, also for a file that is gone. */
function realOf(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		try {
			return join(realpathSync(dirname(path)), basename(path));
		} catch {
			return path;
		}
	}
}

function listed(names: readonly string[]): string {
	const shown = names.slice(0, LISTED).map(clean).join(", ");
	return names.length > LISTED ? `${shown}, and ${names.length - LISTED} more` : shown;
}

export class CaseFolders {
	private readonly home: CaseHome;
	private readonly limits: EvidenceLimits;
	private readonly states = new Map<string, Promise<CaseState>>();
	/** Facts about a call that its result must mention. */
	private readonly notes = new Map<string, readonly string[]>();

	constructor(options: { readonly home?: CaseHome; readonly limits?: EvidenceLimits } = {}) {
		this.home = options.home ?? new CaseHome();
		this.limits = options.limits ?? EVIDENCE_LIMITS;
	}

	/** The case of the session's folder. Asks the user the first time, once per conversation. */
	open(ctx: CaseContext): Promise<CaseState> {
		const cwd = realOf(ctx.cwd ?? process.cwd());
		let state = this.states.get(cwd);
		if (!state) {
			state = this.decide(cwd, ctx).catch((error: unknown) => ({
				kind: "closed" as const,
				folder: cwd,
				reason: errorMessage(error),
			}));
			this.states.set(cwd, state);
		}
		return state;
	}

	/** What the model must know about the folder, for the system prompt. */
	async describe(ctx: CaseContext): Promise<string> {
		const state = await this.open(ctx);
		switch (state.kind) {
			case "case":
				return `The current folder is a case. Its files are evidence: Aïdi hashes each one and keeps a frozen copy before you read it, and nothing can change the originals. \`read\` and \`grep\` open the frozen copies, and \`xonsh\` starts among them, so use paths relative to the current folder in all three. \`xonsh\` can write only in ${state.evidence.workDir}; put results there and read them by that full path. Everything outside the current folder belongs to the user and asks them first: look there only when they ask you to.`;
			case "own":
				return `The current folder holds its own case records. \`xonsh\` can write only in ${join(state.caseDir, "working")}.`;
			case "closed":
				return `The current folder is not a case, so \`read\`, \`grep\`, and \`xonsh\` cannot open its files. \`ls\` and \`find\` can still list names. Reason: ${clean(state.reason)}`;
		}
	}

	/**
	 * Whether a built-in tool may look at `requested` without a question. These
	 * tools run with all of the user's rights and are not sandboxed, so only the
	 * folder, its case, and Aïdi's documentation are open. Everything else on the
	 * Mac is the user's, and what the agent reads goes to a model provider.
	 */
	async reach(ctx: CaseContext, tool: string, requested: string): Promise<Reach> {
		const cwd = ctx.cwd ?? process.cwd();
		const real = realOf(tool === "read" ? resolveReadPath(requested, cwd) : resolveToCwd(requested || ".", cwd));
		// Aïdi's API keys. A search of any folder above them would show them too.
		const keys = realOf(join(getAgentDir(), "auth.json"));
		if (real === keys || (tool === "grep" && inside(keys, real))) return { kind: "never" };
		const state = await this.open(ctx);
		const own =
			state.kind === "case"
				? [state.evidence.folder, state.evidence.caseDir]
				: [state.kind === "own" ? state.caseDir : state.folder];
		const open = [...own, getDocsPath(), getExamplesPath(), getReadmePath()];
		return open.some((path) => inside(real, realOf(path))) ? { kind: "open" } : { kind: "ask", path: real };
	}

	/** Before `read` or `grep` opens `requested`. A tool that takes a single file, as `read` does, asks as `read`. */
	async planRead(ctx: CaseContext, tool: "read" | "grep", requested: string): Promise<ReadPlan> {
		const cwd = ctx.cwd ?? process.cwd();
		const state = await this.open(ctx);
		if (state.kind === "own") return PASS;
		const folder = state.kind === "case" ? state.evidence.folder : state.folder;
		const path = tool === "read" ? resolveReadPath(requested, cwd) : resolveToCwd(requested || ".", cwd);
		const real = realOf(path);
		if (!inside(real, folder)) {
			const named = join(realOf(dirname(path)), basename(path));
			return inside(named, folder)
				? { kind: "refuse", reason: `${clean(requested)} is a link that leads out of the case folder` }
				: PASS;
		}
		// Aïdi's own documentation and records are not evidence, even in a case folder that holds them.
		if ([getPackageDir(), join(homedir(), ".aidi")].some((own) => inside(real, realOf(own)))) return PASS;
		if (state.kind === "closed") return { kind: "refuse", reason: state.reason };

		const { evidence } = state;
		const name = evidence.nameOf(real) ?? "";
		const frozen = evidence.frozenPath(name);
		const stats = statSync(real, { throwIfNoEntry: false });
		if (!stats) {
			// Gone since it was registered: the case still holds it. Otherwise the tool reports it missing.
			if (!existsSync(frozen)) return PASS;
			return {
				kind: "register",
				path: frozen,
				caseDir: evidence.caseDir,
				commit: async (id) => {
					this.note(id, ["The original is gone. This is the copy the case kept."]);
					return undefined;
				},
			};
		}
		if (tool === "read" && stats.isDirectory()) return PASS;

		const survey = await evidence.survey(name, ctx.signal);
		const single = !stats.isDirectory();
		return {
			kind: "register",
			path: frozen,
			caseDir: evidence.caseDir,
			...this.question(survey),
			commit: (id) =>
				this.commit(ctx, evidence, name, id, async (done) => {
					const { references, failed } = done;
					if (single) {
						const reference = references.find((file) => file.registered);
						if (reference) await this.check(ctx, evidence, reference.name);
						return failed[0] ? `cannot register ${clean(name)}: ${failed[0].reason}` : undefined;
					}
					if (references.length > 0) {
						done.notes.push(
							`Not searched, because they are too large to copy into the case: ${listed(references.map((file) => file.name))}. Search one by naming it.`,
						);
					}
					return undefined;
				}),
		};
	}

	/** Before `xonsh` runs. Which files it reads is unknown, so every file of the folder is registered. */
	async planShell(ctx: CaseContext, command: string): Promise<ShellPlan> {
		const state = await this.open(ctx);
		if (state.kind === "closed") return { kind: "refuse", reason: state.reason };
		if (state.kind === "own") {
			try {
				const place = { caseDir: state.caseDir, evidence: caseEvidencePaths(state.caseDir), start: "." };
				return { kind: "register", place, commit: async () => undefined };
			} catch (error) {
				return { kind: "refuse", reason: errorMessage(error) };
			}
		}
		const { evidence } = state;
		const survey = await evidence.survey("", ctx.signal);
		const wanted = new Set(
			survey.references.filter(({ name }) => command.includes(basename(name))).map(({ name }) => name),
		);
		return {
			kind: "register",
			place: {
				caseDir: evidence.caseDir,
				evidence: survey.references.filter(({ name }) => wanted.has(name)).map(({ path }) => path),
				start: "files",
			},
			...this.question(survey),
			commit: (id) =>
				this.commit(ctx, evidence, "", id, async ({ references, notes }) => {
					for (const { name, registered } of references) {
						if (registered && wanted.has(name)) await this.check(ctx, evidence, name);
					}
					const closed = references.filter(({ name }) => !wanted.has(name));
					if (closed.length > 0) {
						notes.push(
							`Too large to copy into the case, so readable only by a command that names them: ${listed(closed.map(({ name }) => name))}.`,
						);
					}
					return undefined;
				}),
		};
	}

	/** Takes what a call's result must mention. */
	takeNotes(toolCallId: string): string | undefined {
		const notes = this.notes.get(toolCallId);
		this.notes.delete(toolCallId);
		return notes && notes.length > 0 ? `[Aïdi: ${notes.join(" ")}]` : undefined;
	}

	// -------------------------------------------------------------- the folder

	private async decide(cwd: string, ctx: CaseContext): Promise<CaseState> {
		const location = this.home.locate(cwd);
		switch (location.kind) {
			case "own":
				return { kind: "own", caseDir: location.caseDir };
			case "found":
				return { kind: "case", evidence: new CaseEvidence(location.caseDir, location.folder) };
			case "refused":
				if (ctx.hasUI !== false) ctx.ui.notify(location.reason, "warning");
				return { kind: "closed", folder: location.folder, reason: location.reason };
			default:
				return this.ask(location, ctx);
		}
	}

	private async ask(
		location: Extract<CaseLocation, { kind: "none" | "moved" | "replaced" }>,
		ctx: CaseContext,
	): Promise<CaseState> {
		const { folder, caseDir } = location;
		if (ctx.hasUI === false) {
			return {
				kind: "closed",
				folder,
				reason: `${folder} is not a case yet. Start aidi there once and accept it, or run: aidi case init`,
			};
		}
		const provider = ctx.model ? `${ctx.model.provider} (${ctx.model.id})` : "the model provider you choose";
		const [heading, options, records] =
			location.kind === "none"
				? ["Use this folder as a case?", [YES, NO], `Records are kept in ${caseDir}`]
				: location.kind === "moved"
					? [
							"Is this the folder of an earlier case?",
							[SAME, NEW, NO],
							`It looks like ${clean(location.previousPath)}, whose records are in ${caseDir}`,
						]
					: [
							"This is not the folder the earlier case here was made for.",
							[NEW, EARLIER, NO],
							`The earlier records are in ${caseDir}`,
						];
		const title = [
			heading,
			`  ${clean(folder)}`,
			"  Aïdi only reads the files here. It hashes each one and keeps a frozen copy before the agent reads it.",
			`  ${records}`,
			`  What the agent reads is sent to ${provider}.`,
		].join("\n");
		const answer = await ctx.ui.select(title, [...options]);
		const details = ctx.model ? { provider: ctx.model.provider, model: ctx.model.id } : {};
		switch (answer) {
			case YES:
			case NEW: {
				const created = this.home.create(folder, { details });
				ctx.ui.notify(`Case records: ${created}`, "info");
				return { kind: "case", evidence: new CaseEvidence(created, folder) };
			}
			case SAME:
			case EARLIER:
				this.home.continueWith(caseDir, folder);
				return { kind: "case", evidence: new CaseEvidence(caseDir, folder) };
			default:
				return {
					kind: "closed",
					folder,
					reason: "the user did not make this folder a case, so its files stay closed; /new asks again",
				};
		}
	}

	// -------------------------------------------------------------- the files

	private question({ pending, pendingBytes }: EvidenceSurvey): { readonly question?: string } {
		if (pending.length <= this.limits.askAboveFiles && pendingBytes <= this.limits.askAboveBytes) return {};
		return { question: `first hashes and freezes ${count(pending.length, "file")}, ${formatBytes(pendingBytes)}` };
	}

	/** Registers what `name` covers, one call at a time, and collects what the result must say. */
	private commit(
		ctx: CaseContext,
		evidence: CaseEvidence,
		name: string,
		toolCallId: string | undefined,
		finish: (done: {
			readonly references: EvidenceSurvey["references"];
			readonly failed: readonly { readonly name: string; readonly reason: string }[];
			readonly notes: string[];
		}) => Promise<string | undefined>,
	): Promise<string | undefined> {
		return evidence.exclusive(async () => {
			try {
				// Surveyed again: another call may have registered the same files meanwhile.
				const survey = await evidence.survey(name, ctx.signal);
				const { evidence: added, failed } = await evidence.register(survey, {
					actor: "agent",
					tool: TOOL,
					...this.progress(ctx),
				});
				const notes: string[] = [];
				if (added.length > 0) notes.push(`Registered ${count(added.length, "file")} as evidence.`);
				if (failed.length > 0) {
					notes.push(`Could not read: ${listed(failed.map((file) => `${file.name} (${file.reason})`))}.`);
				}
				if (survey.skipped.length > 0) {
					notes.push(`Skipped: ${listed(survey.skipped.map((file) => `${file.name} (${file.reason})`))}.`);
				}
				if (survey.links.length > 0) {
					notes.push(`Links are not followed: ${listed(survey.links.map((link) => link.name))}.`);
				}
				const refusal = await finish({ references: survey.references, failed, notes });
				if (!refusal) this.note(toolCallId, notes);
				return refusal;
			} catch (error) {
				if (ctx.signal?.aborted) return "stopped by the user while Aïdi was hashing files";
				return error instanceof CaseError ? error.message : `cannot register evidence: ${errorMessage(error)}`;
			} finally {
				ctx.ui.setStatus?.(STATUS, undefined);
			}
		});
	}

	private check(ctx: CaseContext, evidence: CaseEvidence, name: string): Promise<void> {
		return evidence.verifyReference(name, this.progress(ctx));
	}

	private progress(ctx: CaseContext): Pick<RegisterOptions, "signal" | "onProgress"> {
		let shownAt = 0;
		return {
			...(ctx.signal ? { signal: ctx.signal } : {}),
			onProgress: ({ name, file, files, bytes, totalBytes }) => {
				const now = Date.now();
				if (now - shownAt < 100) return;
				shownAt = now;
				const percent = totalBytes > 0 ? ` ${Math.min(100, Math.floor((bytes / totalBytes) * 100))}%` : "";
				ctx.ui.setStatus?.(STATUS, `Hashing ${file} of ${files}${percent} · ${sanitizeGuestLine(name, 40)}`);
			},
		};
	}

	private note(toolCallId: string | undefined, notes: readonly string[]): void {
		if (toolCallId !== undefined && notes.length > 0) this.notes.set(toolCallId, notes);
	}
}
