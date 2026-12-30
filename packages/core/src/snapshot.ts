/**
 * Case snapshots: the versioned persistence envelope.
 *
 * A snapshot is the complete record set of one case in insertion order.
 * Restoring validates every invariant the live store enforces — no orphan
 * records, no unsupported finding states, no duplicate identifiers — so a
 * tampered or hand-edited snapshot fails closed instead of loading. The
 * SQLite store will share this envelope as its import/export format.
 */
import type { Entity, EntityLink } from "./entity.ts";
import type { EvidenceItem } from "./evidence.ts";
import { normalizeHashes } from "./evidence.ts";
import type { ForensicEvent } from "./event.ts";
import { validateDataType } from "./event.ts";
import type { Finding, FindingState } from "./finding.ts";
import type { ForensicCase } from "./case.ts";
import type { ToolRun } from "./tool-run.ts";
import { validateToolRunOutput } from "./tool-run.ts";
import type { CaseStore, CaseStoreOptions } from "./store.ts";
import { InMemoryCaseStore } from "./store.ts";

export interface CaseSnapshot {
	readonly schemaVersion: 1;
	readonly case: ForensicCase;
	readonly evidence: readonly EvidenceItem[];
	readonly toolRuns: readonly ToolRun[];
	readonly events: readonly ForensicEvent[];
	readonly entities: readonly Entity[];
	readonly links: readonly EntityLink[];
	readonly findings: readonly Finding[];
}

export const SNAPSHOT_SCHEMA_VERSION = 1;

/** Serializes a store's records in insertion order. */
export function snapshotCaseStore(store: CaseStore): CaseSnapshot {
	return {
		schemaVersion: SNAPSHOT_SCHEMA_VERSION,
		case: store.caseRecord,
		evidence: store.listEvidence(),
		toolRuns: store.listToolRuns(),
		events: store.listEvents(),
		entities: store.listEntities(),
		links: store.listLinks(),
		findings: store.listFindings(),
	};
}

function fail(message: string): never {
	throw new Error(`Invalid case snapshot: ${message}`);
}

function requireUnique(ids: readonly string[], kind: string): void {
	const seen = new Set<string>();
	for (const id of ids) {
		if (seen.has(id)) fail(`duplicate ${kind} id ${id}`);
		seen.add(id);
	}
}

function requireKnown(id: string, known: ReadonlySet<string>, what: string): void {
	if (!known.has(id)) fail(`${what} references unknown ${what.endsWith("id") ? "id" : "record"} ${id}`);
}

const TOOL_RUN_STATUSES: readonly ToolRun["status"][] = [
	"running",
	"completed",
	"failed",
	"blocked",
	"aborted",
	"truncated",
];

const FINDING_STATES: readonly FindingState[] = ["claimed", "recorded", "confirmed", "disproved"];

/**
 * Restores a store from a snapshot, validating every invariant before any
 * record is loaded. On success the store continues from the snapshot's state
 * with fresh identifiers for new records.
 */
export function restoreCaseStore(snapshot: CaseSnapshot, options: CaseStoreOptions = {}): InMemoryCaseStore {
	if (snapshot.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
		fail(`unsupported schema version ${String(snapshot.schemaVersion)}`);
	}
	if (typeof snapshot.case?.name !== "string" || snapshot.case.name.trim().length === 0) {
		fail("case record is missing or has an empty name");
	}

	requireUnique(
		snapshot.evidence.map((item) => item.id),
		"evidence",
	);
	requireUnique(
		snapshot.toolRuns.map((run) => run.id),
		"tool run",
	);
	requireUnique(
		snapshot.events.map((event) => event.id),
		"event",
	);
	requireUnique(
		snapshot.entities.map((entity) => entity.id),
		"entity",
	);
	requireUnique(
		snapshot.links.map((link) => link.id),
		"link",
	);
	requireUnique(
		snapshot.findings.map((finding) => finding.id),
		"finding",
	);

	for (const item of snapshot.evidence) {
		try {
			normalizeHashes(item.hashes);
		} catch (error) {
			fail(`evidence ${item.id}: ${(error as Error).message}`);
		}
	}

	for (const run of snapshot.toolRuns) {
		if (!TOOL_RUN_STATUSES.includes(run.status)) {
			fail(`tool run ${run.id}: unknown status ${String(run.status)}`);
		}
		if (run.tool.name.trim().length === 0 || run.tool.version.trim().length === 0) {
			fail(`tool run ${run.id}: tool identity is incomplete`);
		}
		if (run.output === undefined) continue;
		try {
			validateToolRunOutput(run.output);
		} catch (error) {
			fail(`tool run ${run.id}: ${(error as Error).message}`);
		}
	}
	// Two answers under one label would let a report cite the wrong one.
	requireUnique(
		snapshot.toolRuns.flatMap((run) => (run.output ? [run.output.label] : [])),
		"output label",
	);

	const evidenceIds = new Set(snapshot.evidence.map((item) => item.id));
	const toolRunIds = new Set(snapshot.toolRuns.map((run) => run.id));
	const eventIds = new Set(snapshot.events.map((event) => event.id));
	const entityIds = new Set(snapshot.entities.map((entity) => entity.id));

	for (const event of snapshot.events) {
		try {
			validateDataType(event.dataType);
		} catch (error) {
			fail(`event ${event.id}: ${(error as Error).message}`);
		}
		if (event.timestampDesc !== undefined && event.timestampDesc.trim().length === 0) {
			fail(`event ${event.id}: empty timestampDesc`);
		}
		requireKnown(event.evidenceId, evidenceIds, `event ${event.id}`);
		requireKnown(event.sourceToolRun, toolRunIds, `event ${event.id}`);
		if (event.pathSpec !== undefined && event.pathSpec.evidenceId !== event.evidenceId) {
			fail(`event ${event.id}: pathSpec addresses different evidence`);
		}
	}

	for (const link of snapshot.links) {
		requireKnown(link.from, entityIds, `link ${link.id}`);
		requireKnown(link.to, entityIds, `link ${link.id}`);
		for (const eventId of link.derivedFrom) {
			requireKnown(eventId, eventIds, `link ${link.id}`);
		}
	}

	for (const finding of snapshot.findings) {
		if (!FINDING_STATES.includes(finding.state)) {
			fail(`finding ${finding.id}: unknown state ${String(finding.state)}`);
		}
		for (const eventId of finding.supports) {
			requireKnown(eventId, eventIds, `finding ${finding.id}`);
		}
		for (const runId of finding.toolRuns) {
			requireKnown(runId, toolRunIds, `finding ${finding.id}`);
		}
		if (finding.state !== "claimed" && finding.supports.length === 0) {
			fail(`finding ${finding.id}: state ${finding.state} requires cited supporting events`);
		}
	}

	const store = new InMemoryCaseStore(snapshot.case, options);
	store.hydrate({
		evidence: snapshot.evidence,
		toolRuns: snapshot.toolRuns,
		events: snapshot.events,
		entities: snapshot.entities,
		links: snapshot.links,
		findings: snapshot.findings,
	});
	return store;
}
