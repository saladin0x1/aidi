/**
 * Scores a Linux program with a trained XGBoost model (ADR 0013).
 *
 * The file is only read, never run. It is hostile input all the same, so its
 * bytes are examined by a separate process (runtime/score_elf.py) in a
 * Seatbelt sandbox of its own. That process gets the open file as its standard
 * input. It can write nothing, start nothing, reach no network, and open
 * neither the case nor the user's files.
 *
 * A score is an observation about a file, not a finding.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { systemTimestamp, type ToolRunId } from "@aidi/core";
import { appendCaseAudit, CaseError, updateCase } from "./case-workspace.ts";
import type { XonshInstallation } from "./xonsh.ts";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const RUNNER = fileURLToPath(new URL("../runtime/score_elf.py", import.meta.url));
const MODEL_DIR = fileURLToPath(new URL("../models/elf-malware/", import.meta.url));
const MAX_BYTES = 100 * 1024 ** 2;
const MAX_REPLY_BYTES = 64 * 1024;
const TIMEOUT_MS = 120_000;

/** What `card.json` says about the model: where it comes from and how good it is. */
export interface ScoreModel {
	readonly name: string;
	readonly algorithm: string;
	readonly data: string;
	readonly modelSha256: string;
	/** Scores from here on raise an alarm. */
	readonly alarmLevel: number;
	readonly collected: { readonly training: string; readonly test: string };
	/** Shares of the test files, from 0 to 1. */
	readonly test: { readonly caught: number; readonly falseAlarms: number; readonly evasiveCaught: number };
}

export interface ScoreReason {
	readonly what: string;
	/** Above zero pushed the score up, below zero pushed it down. */
	readonly effect: number;
}

export type FileScore =
	| {
			readonly status: "scored";
			/** `ember-record`: facts EMBER2024 published about a file, not the file itself. */
			readonly source: "file" | "ember-record";
			readonly score: number;
			readonly suspicious: boolean;
			readonly reasons: readonly ScoreReason[];
			readonly sha256: string;
			readonly bytes: number;
	  }
	/** The model cannot judge this file. That says nothing about the file. */
	| { readonly status: "unsupported"; readonly reason: string; readonly sha256: string; readonly bytes: number }
	| { readonly status: "failed" | "timed-out" | "aborted"; readonly reason: string };

export interface ScoreOptions {
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	/** Replaces the folder of the model; used by tests. */
	readonly modelDir?: string;
}

/** Reads the model's card and checks that the model is the one it describes. */
export function loadScoreModel(modelDir: string = MODEL_DIR): ScoreModel {
	const card = JSON.parse(readFileSync(join(modelDir, "card.json"), "utf8")) as ScoreModel & { schemaVersion: number };
	if (card.schemaVersion !== 1) throw new Error("the model's card.json has an unknown version");
	const sha256 = createHash("sha256")
		.update(readFileSync(join(modelDir, "model.json")))
		.digest("hex");
	if (sha256 !== card.modelSha256) throw new Error("the model is not the one its card.json describes");
	return card;
}

/** The sandbox of the scorer. Paths are passed as parameters, never written into the profile. */
export function scoreProfile(toolRootCount: number): string {
	const roots = Array.from({ length: toolRootCount }, (_, i) => `(subpath (param "TOOL_ROOT_${i}"))`).join(" ");
	return [
		"(version 1)",
		// What is not listed is refused: writing, the network, new processes, other services.
		"(deny default)",
		// `(deny default)` does not cover these three (see S4 to S6 in xonsh.ts).
		"(deny process-info*)",
		"(deny ipc-sysv*)",
		"(deny iokit-get-properties)",
		// Python on macOS replaces itself with a second program once, at its start.
		`(allow process-exec ${roots})`,
		'(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "kern.os") (sysctl-name "kern.version"))',
		"(allow file-read-metadata)",
		`(allow file-read* (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (literal "/dev/urandom") ${roots}`,
		'  (literal (param "RUNNER")) (literal (param "MODEL")))',
		"",
	].join("\n");
}

function parseReply(text: string, alarmLevel: number): FileScore | undefined {
	let reply: Record<string, unknown>;
	try {
		reply = JSON.parse(text) as Record<string, unknown>;
	} catch {
		return undefined;
	}
	const { ok, reason, source, score, sha256, bytes, reasons } = reply;
	if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) || typeof bytes !== "number") return undefined;
	if (ok === false && typeof reason === "string") return { status: "unsupported", reason, sha256, bytes };
	if (ok !== true || typeof score !== "number" || !(score >= 0 && score <= 1) || !Array.isArray(reasons)) return undefined;
	if (source !== "file" && source !== "ember-record") return undefined;
	const checked: ScoreReason[] = [];
	for (const { what, effect } of reasons as Record<string, unknown>[]) {
		if (typeof what !== "string" || typeof effect !== "number") return undefined;
		checked.push({ what, effect });
	}
	return { status: "scored", source, score, suspicious: score >= alarmLevel, reasons: checked, sha256, bytes };
}

/** Scores the file at `path`. Uses the Python that xonsh is installed in; no package is needed. */
export async function scoreFile(
	{ python, toolRoots }: Pick<XonshInstallation, "python" | "toolRoots">,
	path: string,
	{ signal, timeoutMs = TIMEOUT_MS, modelDir = MODEL_DIR }: ScoreOptions = {},
): Promise<FileScore> {
	let file: number | undefined;
	try {
		const { alarmLevel } = loadScoreModel(modelDir);
		// Not blocking, because opening a pipe would wait for a writer that may never come.
		file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
		const stats = fstatSync(file);
		if (!stats.isFile()) return { status: "failed", reason: "not a regular file" };
		if (stats.size > MAX_BYTES) {
			return { status: "failed", reason: `larger than ${MAX_BYTES / 1024 ** 2} MiB; the model was never trained on such files` };
		}
		const parameters = [
			...toolRoots.map((root, i) => `TOOL_ROOT_${i}=${root}`),
			`RUNNER=${RUNNER}`,
			`MODEL=${join(modelDir, "model.json")}`,
		].flatMap((parameter) => ["-D", parameter]);
		const child = spawn(
			SANDBOX_EXEC,
			["-p", scoreProfile(toolRoots.length), ...parameters, python, "-I", "-S", "-B", RUNNER, join(modelDir, "model.json")],
			{ cwd: "/", env: { LANG: "en_US.UTF-8" }, stdio: [file, "pipe", "pipe"] },
		);
		return await new Promise<FileScore>((resolve) => {
			let ended: Extract<FileScore, { status: "failed" | "timed-out" | "aborted" }> | undefined;
			const stop = (result: NonNullable<typeof ended>) => {
				ended ??= result;
				child.kill("SIGKILL");
			};
			let reply = "";
			let errors = "";
			child.stdout!.on("data", (chunk: Buffer) => {
				reply += chunk.toString("utf8");
				if (reply.length > MAX_REPLY_BYTES) stop({ status: "failed", reason: "the scorer's answer is too long" });
			});
			child.stderr!.on("data", (chunk: Buffer) => {
				errors = (errors + chunk.toString("utf8")).slice(-500);
			});
			const timer = setTimeout(
				() => stop({ status: "timed-out", reason: `stopped after ${timeoutMs / 1000} s` }),
				timeoutMs,
			);
			const onAbort = () => stop({ status: "aborted", reason: "stopped by the user" });
			if (signal?.aborted) onAbort();
			signal?.addEventListener("abort", onAbort, { once: true });
			const finish = (result: FileScore) => {
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
				resolve(ended ?? result);
			};
			child.on("error", (error) => finish({ status: "failed", reason: error.message }));
			child.on("close", (code) => {
				const result = code === 0 ? parseReply(reply, alarmLevel) : undefined;
				const detail = errors.trim().split("\n").at(-1) || `exit status ${String(code)}`;
				finish(result ?? { status: "failed", reason: `the scorer gave no valid answer (${detail})` });
			});
		});
	} catch (error) {
		return { status: "failed", reason: error instanceof Error ? error.message : String(error) };
	} finally {
		if (file !== undefined) closeSync(file);
	}
}

/**
 * Records a score in the case as a tool run and an event on the evidence item.
 * Refuses when the bytes that were scored are not the evidence `sha256`.
 */
export async function recordFileScore(
	caseDir: string,
	name: string,
	result: FileScore,
	model: ScoreModel,
	startedAt: number,
): Promise<ToolRunId> {
	const { caseId, evidenceId, runId } = await updateCase(caseDir, (store) => {
		const sha256 = "sha256" in result ? result.sha256 : undefined;
		const item = sha256 ? store.listEvidence().find(({ hashes }) => hashes.sha256 === sha256) : undefined;
		if (sha256 && !item) throw new CaseError(`the bytes that were scored (${sha256}) are not evidence of this case`);
		const run = store.recordToolRun({
			tool: { name: "score_file", version: `${model.name} ${model.modelSha256.slice(0, 12)}`, adapter: "file-score" },
			args: { file: name, ...(sha256 ? { sha256 } : {}), modelSha256: model.modelSha256, alarmLevel: model.alarmLevel },
			status: result.status === "scored" ? "completed" : result.status === "aborted" ? "aborted" : "failed",
			startedAt: systemTimestamp(startedAt),
			endedAt: systemTimestamp(Date.now()),
			...(result.status === "scored" ? {} : { error: result.reason }),
		});
		if (item && result.status === "scored") {
			const { source, score, suspicious, reasons } = result;
			store.addEvent({
				evidenceId: item.id,
				dataType: "ml:score:elf",
				sourceToolRun: run.id,
				attributes: { score, alarmLevel: model.alarmLevel, suspicious, source, reasons },
			});
		}
		return { caseId: store.caseRecord.id, evidenceId: item?.id, runId: run.id };
	});
	appendCaseAudit(caseDir, {
		timestamp: new Date().toISOString(),
		actor: "agent",
		action: "file-score",
		caseId,
		...(evidenceId ? { subject: evidenceId } : {}),
		details: { status: result.status, ...(result.status === "scored" ? { score: result.score } : {}) },
	});
	return runId;
}
