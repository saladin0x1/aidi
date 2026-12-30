/**
 * Tool runs: one recorded execution of a tool.
 *
 * Every event and every finding cites tool runs, so a report can always
 * answer "which tool, which version, which arguments produced this". Runs
 * are recorded with their final status; aborted, blocked, failed, and
 * truncated runs are kept, never discarded.
 */
import type { ToolRunId } from "./ids.ts";
import type { ForensicTimestamp } from "./timestamp.ts";

export type ToolRunStatus =
	| "running"
	| "completed"
	| "failed"
	| "blocked"
	| "aborted"
	| "truncated";

export interface ToolIdentity {
	/** Tool name as the adapter reports it, e.g. `aidi-kit` or `fls`. */
	readonly name: string;
	/** Exact tool version, captured at run time. */
	readonly version: string;
	/** Adapter that produced the run, e.g. `tsk-list`. */
	readonly adapter?: string;
}

/** The saved answer of a run, so that a finding or a report can cite the bytes behind it (ADR 0018). */
export interface ToolRunOutput {
	/** Short name the agent and the reader use: `R1`, `R2`, and so on, in the order they were saved. */
	readonly label: string;
	readonly sha256: string;
	readonly bytes: number;
}

export interface ToolRun {
	readonly id: ToolRunId;
	readonly tool: ToolIdentity;
	readonly args: Readonly<Record<string, unknown>>;
	readonly status: ToolRunStatus;
	readonly startedAt: ForensicTimestamp;
	readonly endedAt?: ForensicTimestamp;
	readonly error?: string;
	/** Absent when nothing was saved, as in cases made before outputs were kept. */
	readonly output?: ToolRunOutput;
}

export interface RecordToolRunInput {
	readonly tool: ToolIdentity;
	readonly args?: Readonly<Record<string, unknown>>;
	/** Defaults to `completed`. */
	readonly status?: ToolRunStatus;
	/** Defaults to the store's current time. */
	readonly startedAt?: ForensicTimestamp;
	readonly endedAt?: ForensicTimestamp;
	readonly error?: string;
}

/** Validates tool-run input; throws with a field-specific message. */
export function validateToolRunInput(input: RecordToolRunInput): void {
	if (input.tool.name.trim().length === 0) {
		throw new TypeError("ToolRun tool name must not be empty");
	}
	if (input.tool.version.trim().length === 0) {
		throw new TypeError("ToolRun tool version must not be empty");
	}
}

/** Checks a saved output's record. The label becomes a file name, so its form is fixed. */
export function validateToolRunOutput(output: ToolRunOutput): void {
	if (typeof output.label !== "string" || !/^R[1-9]\d{0,6}$/.test(output.label)) {
		throw new TypeError(`Invalid output label: ${JSON.stringify(output.label)}`);
	}
	if (typeof output.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(output.sha256)) {
		throw new TypeError("Output sha256 must be 64 lowercase hex characters");
	}
	if (!Number.isInteger(output.bytes) || output.bytes < 0) {
		throw new TypeError("Output bytes must be a non-negative integer");
	}
}
