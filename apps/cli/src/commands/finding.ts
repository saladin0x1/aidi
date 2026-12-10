/**
 * `aidi-case finding add|review` — claims, and the human review gate.
 *
 * The store enforces the evidence-versus-claims chain: a finding with cited
 * events is `recorded`, without support it is `claimed`, and only this
 * human-run review command can confirm or disprove.
 */
import { type Confidence, type EventId, type FindingState } from "@aidi/core";
import { appendAudit } from "../audit.ts";
import { CliError } from "../cli-error.ts";
import { assertCaseDir } from "../layout.ts";
import { loadCase, saveCase } from "../persist.ts";

export interface FindingAddArgs {
	readonly caseDir: string;
	readonly claim: string;
	readonly confidence: Confidence;
	readonly questionId?: string;
	readonly supports: readonly string[];
	readonly limitations: readonly string[];
}

export interface FindingReviewArgs {
	readonly caseDir: string;
	readonly findingId: string;
	readonly state: "confirmed" | "disproved";
}

const CONFIDENCES: readonly Confidence[] = ["low", "medium", "high"];

export function runFindingAdd(args: FindingAddArgs): void {
	const caseDir = assertCaseDir(args.caseDir);
	const store = loadCase(caseDir);

	const finding = store.addFinding({
		claim: args.claim,
		confidence: args.confidence,
		questionId: args.questionId,
		supports: args.supports.map((id) => id as EventId),
		limitations: args.limitations,
	});

	appendAudit(caseDir, {
		timestamp: new Date().toISOString(),
		actor: "user",
		action: "finding-add",
		caseId: store.caseRecord.id,
		subject: finding.id,
		details: { state: finding.state, confidence: finding.confidence },
	});
	saveCase(caseDir, store);

	console.log(`Finding ${finding.id}: ${finding.claim}`);
	console.log(`  state: ${finding.state}  confidence: ${finding.confidence}`);
	if (finding.questionId) console.log(`  question: ${finding.questionId}`);
	if (finding.supports.length > 0) {
		console.log(`  supports: ${finding.supports.join(", ")}`);
	} else {
		console.log("  supports: none — this is a claim without recorded evidence");
	}
	console.log("  Only human review (finding review) can confirm or disprove it.");
}

export function runFindingReview(args: FindingReviewArgs): void {
	const caseDir = assertCaseDir(args.caseDir);
	const store = loadCase(caseDir);

	const before = store.getFinding(args.findingId);
	if (!before) {
		throw new CliError(`no such finding: ${args.findingId}`);
	}
	const after = store.setFindingState(args.findingId as never, args.state as FindingState);

	appendAudit(caseDir, {
		timestamp: new Date().toISOString(),
		actor: "user",
		action: "finding-review",
		caseId: store.caseRecord.id,
		subject: after.id,
		details: { from: before.state, to: after.state },
	});
	saveCase(caseDir, store);

	console.log(`Finding ${after.id}: ${before.state} -> ${after.state}`);
	console.log(`  claim: ${after.claim}`);
}

export function parseConfidence(value: string): Confidence {
	if (!CONFIDENCES.includes(value as Confidence)) {
		throw new CliError(`confidence must be one of: ${CONFIDENCES.join(", ")}`);
	}
	return value as Confidence;
}
