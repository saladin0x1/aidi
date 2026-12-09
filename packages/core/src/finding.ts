/**
 * Findings: claims with evidence states, after AgentDFIR.
 *
 * A finding is a claim, not a fact. Its state records where the claim stands
 * in the evidence-versus-claims chain:
 *
 * - `claimed` — asserted (typically by the model) with no recorded support.
 * - `recorded` — backed by cited events; the claim now has recorded evidence.
 * - `confirmed` — a human reviewed the support and accepted the claim.
 * - `disproved` — a human reviewed the support and rejected the claim.
 *
 * The store enforces that only `claimed` findings may exist without cited
 * supporting events. A model can never promote its own claim past `recorded`;
 * only cited events and human review do that.
 */
import type { EventId, FindingId, ToolRunId } from "./ids.ts";
import type { ForensicTimestamp } from "./timestamp.ts";

export type FindingState = "claimed" | "recorded" | "confirmed" | "disproved";

export type Confidence = "low" | "medium" | "high";

export interface Finding {
	readonly id: FindingId;
	/** DFIQ-style question identifier this finding answers, e.g. `Q1024`. */
	readonly questionId?: string;
	readonly claim: string;
	readonly state: FindingState;
	readonly confidence: Confidence;
	/** Events supporting the claim. */
	readonly supports: readonly EventId[];
	/** Tool runs cited by the claim. */
	readonly toolRuns: readonly ToolRunId[];
	/** Stated limitations: parser coverage, missing data, alternatives. */
	readonly limitations: readonly string[];
	readonly createdAt: ForensicTimestamp;
}

export interface AddFindingInput {
	readonly questionId?: string;
	readonly claim: string;
	/** Defaults to `recorded` with support, `claimed` without. */
	readonly state?: FindingState;
	readonly confidence: Confidence;
	readonly supports?: readonly EventId[];
	readonly toolRuns?: readonly ToolRunId[];
	readonly limitations?: readonly string[];
}

const STATES: readonly FindingState[] = ["claimed", "recorded", "confirmed", "disproved"];
const CONFIDENCES: readonly Confidence[] = ["low", "medium", "high"];

export function validateFindingInput(input: AddFindingInput): void {
	if (input.claim.trim().length === 0) {
		throw new TypeError("Finding claim must not be empty");
	}
	if (!CONFIDENCES.includes(input.confidence)) {
		throw new TypeError(`Unknown confidence: ${input.confidence}`);
	}
	if (input.state !== undefined && !STATES.includes(input.state)) {
		throw new TypeError(`Unknown finding state: ${input.state}`);
	}
	if (input.questionId !== undefined && !/^[SFQ]\d{4}(\.\d{2})?$/.test(input.questionId)) {
		throw new TypeError(`Invalid DFIQ question id: ${JSON.stringify(input.questionId)}`);
	}
}

/**
 * The state a finding may take given its support. Findings without cited
 * events can only be `claimed`; findings with support start `recorded`.
 */
export function resolveFindingState(
	input: AddFindingInput,
): FindingState {
	if (input.state !== undefined) return input.state;
	return (input.supports?.length ?? 0) > 0 ? "recorded" : "claimed";
}

/** Whether a state transition is allowed. Only human review confirms. */
export function canTransitionFindingState(from: FindingState, to: FindingState): boolean {
	if (from === to) return false;
	switch (to) {
		case "confirmed":
		case "disproved":
			// Human review of recorded support.
			return from === "recorded" || from === "confirmed";
		case "recorded":
			return from === "claimed";
		case "claimed":
			return false;
	}
}
