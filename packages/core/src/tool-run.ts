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

export interface ToolRun {
	readonly id: ToolRunId;
	readonly tool: ToolIdentity;
	readonly args: Readonly<Record<string, unknown>>;
	readonly status: ToolRunStatus;
	readonly startedAt: ForensicTimestamp;
	readonly endedAt?: ForensicTimestamp;
	readonly error?: string;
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
