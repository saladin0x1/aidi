/**
 * Forensic events: the canonical normalized observation record.
 *
 * After plaso: every observation from every tool becomes an event with a
 * typed `data_type` (e.g. `macos:quarantine:entry`, `vm:process:spawn`,
 * `fs:mft:record`), an optional normalized timestamp, an optional pathspec,
 * and the tool run that produced it. Raw tool output never enters the store
 * directly; adapters normalize first.
 */
import type { EvidenceId, EventId, ToolRunId } from "./ids.ts";
import type { PathSpec } from "./pathspec.ts";
import type { ForensicTimestamp } from "./timestamp.ts";

export interface ForensicEvent {
	readonly id: EventId;
	readonly evidenceId: EvidenceId;
	readonly pathSpec?: PathSpec;
	readonly timestamp?: ForensicTimestamp;
	/** What the timestamp means, e.g. `file_created`, `api_call`, `last_logon`. */
	readonly timestampDesc?: string;
	/** Typed event kind, e.g. `macos:quarantine:entry`. */
	readonly dataType: string;
	readonly sourceToolRun: ToolRunId;
	readonly attributes: Readonly<Record<string, unknown>>;
}

export interface AddEventInput {
	readonly evidenceId: EvidenceId;
	readonly pathSpec?: PathSpec;
	readonly timestamp?: ForensicTimestamp;
	readonly timestampDesc?: string;
	readonly dataType: string;
	readonly sourceToolRun: ToolRunId;
	readonly attributes?: Readonly<Record<string, unknown>>;
}

/**
 * Data type grammar: a lowercase source, then one to three colon-separated
 * artifact and event segments, e.g. `macos:quarantine:entry`.
 */
const DATA_TYPE_PATTERN = /^[a-z][a-z0-9]*(?::[a-z0-9][a-z0-9_-]*){1,3}$/;

export function validateDataType(dataType: string): void {
	if (!DATA_TYPE_PATTERN.test(dataType)) {
		throw new TypeError(
			`Invalid event data type: ${JSON.stringify(dataType)} (expected e.g. macos:quarantine:entry)`,
		);
	}
}

/** Validates event input shape; referential checks happen in the store. */
export function validateEventInput(input: AddEventInput): void {
	validateDataType(input.dataType);
	if (input.timestampDesc !== undefined && input.timestampDesc.trim().length === 0) {
		throw new TypeError("Event timestampDesc must not be empty");
	}
	if (input.pathSpec !== undefined && input.pathSpec.evidenceId !== input.evidenceId) {
		throw new TypeError("Event pathSpec must address the same evidence as the event");
	}
}
