/**
 * The agent's `score_file` tool (ADR 0013): how much a Linux program looks like
 * malware to a trained XGBoost model.
 *
 * The permission gate registers the file as evidence and calls `approve` with
 * its frozen copy. `execute` scores exactly that copy and records the result
 * in the case. A call the gate did not approve scores nothing.
 */
import {
	discoverXonsh,
	type FileScore,
	loadScoreModel,
	recordFileScore,
	type ScoreModel,
	type ScoreOptions,
	scoreFile,
	type XonshInstallation,
} from "@aidi/tool-adapters";
import { ok, stringParam, tool, type VmExtensionApi, type VmToolResult } from "./vm-tools.ts";

export const SCORE_TOOL = "score_file";

/** The adapter operations the tool uses; replaced by fakes in tests. */
export interface ScorePort {
	discover: typeof discoverXonsh;
	model(): ScoreModel;
	score(installation: XonshInstallation, path: string, options: ScoreOptions): Promise<FileScore>;
	record: typeof recordFileScore;
}

const realPort: ScorePort = {
	discover: discoverXonsh,
	model: loadScoreModel,
	score: scoreFile,
	record: recordFileScore,
};

interface ApprovedFile {
	readonly caseDir: string;
	/** The frozen copy. */
	readonly path: string;
	/** The name the agent used. */
	readonly name: string;
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** The result in words. The limits are part of it, so that they reach the user with the score. */
export function describeScore(name: string, result: FileScore, model: ScoreModel): string {
	if (result.status === "unsupported") {
		return `Not scored: ${result.reason}.\nThis says nothing about whether ${name} is harmful.`;
	}
	if (result.status !== "scored") return `Not scored (${result.status}): ${result.reason}.`;
	const { caught, falseAlarms, evasiveCaught } = model.test;
	return [
		`${result.suspicious ? "SUSPICIOUS" : "Not flagged"}: score ${result.score.toFixed(4)}, alarm level ${model.alarmLevel.toFixed(4)} (0 looks harmless, 1 looks like malware)`,
		`File: ${name}, ${result.bytes} bytes, SHA-256 ${result.sha256}`,
		...(result.source === "ember-record"
			? ["This is a record of facts that EMBER2024 published about a file. The scored file itself is not here."]
			: []),
		"What moved the score, strongest first:",
		...result.reasons.map(
			({ what, effect }) => `  ${effect > 0 ? "up  " : "down"} ${Math.abs(effect).toFixed(2)}  ${what}`,
		),
		`Model: ${model.algorithm}, trained on ${model.data}, collected ${model.collected.training}.`,
		`On newer files it had not seen, it caught ${percent(caught)} of the malware and flagged ${percent(falseAlarms)} of the harmless files. Of malware that antivirus products had missed at first, it caught ${percent(evasiveCaught)}.`,
		result.suspicious
			? "This is a reason to look closer, not proof that the file is malware."
			: "This does not mean that the file is harmless.",
	].join("\n");
}

export class FileScores {
	private readonly port: ScorePort;
	private installation: XonshInstallation | undefined;
	private readonly approved = new Map<string, ApprovedFile>();

	constructor(port: ScorePort = realPort) {
		this.port = port;
	}

	approve(toolCallId: string, file: ApprovedFile): void {
		this.approved.set(toolCallId, file);
	}

	async run(toolCallId: string, path: string, signal: AbortSignal | undefined): Promise<VmToolResult> {
		const file = this.approved.get(toolCallId);
		this.approved.delete(toolCallId);
		if (!file || file.path !== path) return failed("Not scored: the permission gate did not approve this call.");
		if (!this.installation) {
			const found = this.port.discover();
			if (!found.ok) return failed(`Not scored: the scorer needs the Python of xonsh. ${found.reason}`);
			this.installation = found.installation;
		}
		const startedAt = Date.now();
		try {
			const model = this.port.model();
			const result = await this.port.score(this.installation, file.path, signal ? { signal } : {});
			const toolRun = await this.port.record(file.caseDir, file.name, result, model, startedAt);
			const text = describeScore(file.name, result, model);
			return result.status === "scored" || result.status === "unsupported"
				? ok(text, { ...result, toolRun })
				: failed(text, { toolRun });
		} catch (error) {
			return failed(`Not scored: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

function failed(text: string, details: VmToolResult["details"] = {}): VmToolResult {
	return { ...ok(text, details), isError: true };
}

export function registerScoreTool(pi: Pick<VmExtensionApi, "registerTool">, scores: FileScores): void {
	const definition = tool(
		SCORE_TOOL,
		"Score how much a Linux program of the case looks like malware (trained XGBoost model, offline)",
		`Score one Linux program (ELF) of the current folder with a machine learning model, XGBoost trained on EMBER2024. The file is read in a sandbox without network access and is never run. The score is saved in the case.

The model knows only Linux programs. For anything else, such as Windows programs, scripts, documents, or archives, the answer is "not scored", which says nothing about the file.

When you report a score:
- Give the score, the alarm level, and what moved it. You cannot change the score.
- What moved it most is the first line of that list, even when a later one is easier to explain. "letters used in texts" is about single characters, not words.
- Say "suspicious" or "not flagged", never "is malware" or "is clean". The model misses malware and flags harmless files.
- It is one observation. Look for others before you suggest a finding.`,
		{ path: { type: "string", description: "The file to score, relative to the current folder" } },
		["path"],
		async () => failed("Not scored."),
	);
	pi.registerTool({
		...definition,
		execute: async (toolCallId, params, signal) => scores.run(toolCallId, stringParam(params, "path"), signal),
	});
}
