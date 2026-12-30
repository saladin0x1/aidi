/**
 * The saved answers of a case's tool runs (ADR 0018): `<case>/runs/R1.txt`,
 * `R2.txt`, and so on. A finding or a report cites them by label.
 *
 * They are what the agent saw, not more. They may hold text from hostile files,
 * so they are data and nothing else.
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemTimestamp, type ToolIdentity, type ToolRun, type ToolRunId, type ToolRunOutput, type ToolRunStatus } from "@aidi/core";
import { CaseError, readCase, updateCase } from "./case-workspace.ts";

const RUNS_DIR = "runs";

export interface ExaminedCall {
	readonly tool: ToolIdentity;
	readonly args: Readonly<Record<string, unknown>>;
	readonly status: ToolRunStatus;
	readonly startedAt: number;
}

export interface SavedRun {
	readonly run: ToolRun;
	readonly output: ToolRunOutput;
	readonly text: string;
}

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const fileOf = (caseDir: string, label: string) => join(caseDir, RUNS_DIR, `${label}.txt`);

/**
 * Saves what a tool answered. `call` is the run to record, or the ID of one
 * that the tool's own adapter has recorded already.
 */
export async function saveRunOutput(caseDir: string, call: ExaminedCall | ToolRunId, text: string): Promise<ToolRunOutput> {
	const bytes = Buffer.from(text, "utf8");
	return updateCase(caseDir, (store) => {
		const id =
			typeof call === "string"
				? call
				: store.recordToolRun({
						tool: call.tool,
						args: call.args,
						status: call.status,
						startedAt: systemTimestamp(call.startedAt),
						endedAt: systemTimestamp(Date.now()),
					}).id;
		const output = store.attachOutput(id, { sha256: sha256Of(bytes), bytes: bytes.length });
		// Written before the record of it, under the case's lock: a label in the case always has its file.
		mkdirSync(join(caseDir, RUNS_DIR), { recursive: true, mode: 0o700 });
		const file = fileOf(caseDir, output.label);
		const temp = `${file}.tmp`;
		writeFileSync(temp, bytes, { mode: 0o600 });
		chmodSync(temp, 0o400);
		renameSync(temp, file);
		return output;
	});
}

/** Every saved answer of the case, by label. Fails closed when one is missing or has changed. */
export function readRunOutputs(caseDir: string, labels?: ReadonlySet<string>): ReadonlyMap<string, SavedRun> {
	const saved = new Map<string, SavedRun>();
	for (const run of readCase(caseDir).listToolRuns()) {
		const { output } = run;
		if (!output || (labels && !labels.has(output.label))) continue;
		let bytes: Buffer;
		try {
			bytes = readFileSync(fileOf(caseDir, output.label));
		} catch {
			throw new CaseError(`the saved answer of ${output.label} is missing from the case`);
		}
		if (sha256Of(bytes) !== output.sha256) {
			throw new CaseError(`the saved answer of ${output.label} has changed since it was saved`);
		}
		saved.set(output.label, { run, output, text: bytes.toString("utf8") });
	}
	return saved;
}
