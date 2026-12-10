import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	createCase,
	type CaseSnapshot,
	InMemoryCaseStore,
	type InMemoryCaseStore as Store,
	restoreCaseStore,
	snapshotCaseStore,
} from "../src/index.ts";

function buildFullStore(): Store {
	const store = new InMemoryCaseStore(createCase({ name: "snapshot test" }));
	const evidence = store.registerEvidence({
		displayName: "disk.img",
		hashes: { sha256: "a".repeat(64) },
		sizeBytes: 1024,
		source: { kind: "disk-image", path: "/evidence/disk.img" },
	});
	const run = store.recordToolRun({
		tool: { name: "aidi-kit", version: "0.1.0", adapter: "hash" },
		args: { path: "/evidence/disk.img" },
	});
	const event = store.addEvent({
		evidenceId: evidence.id,
		dataType: "fs:file:ingested",
		sourceToolRun: run.id,
		attributes: { sha256: "a".repeat(64) },
	});
	const process = store.addEntity({ kind: "process", keys: { pid: "42" }, displayName: "sh" });
	const file = store.addEntity({ kind: "file", keys: { sha256: "a".repeat(64) }, displayName: "disk.img" });
	store.addLink({ from: file.id, to: process.id, relation: "executed_by", derivedFrom: [event.id] });
	const finding = store.addFinding({
		claim: "The image contains a spawned shell",
		confidence: "medium",
		supports: [event.id],
		toolRuns: [run.id],
	});
	store.setFindingState(finding.id, "confirmed");
	return store;
}

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function roundTrip(store: Store): Store {
	const snapshot = snapshotCaseStore(store);
	// Persistence goes through JSON; the envelope must survive it byte-for-byte.
	const revived = JSON.parse(JSON.stringify(snapshot)) as CaseSnapshot;
	return restoreCaseStore(revived);
}

/** A write-compatible view of a snapshot for tampering tests. */
type WritableSnapshot = {
	-readonly [K in keyof CaseSnapshot]: CaseSnapshot[K] extends readonly (infer T)[] ? T[] : CaseSnapshot[K];
};

function tamperedSnapshot(): WritableSnapshot {
	return JSON.parse(JSON.stringify(snapshotCaseStore(buildFullStore()))) as WritableSnapshot;
}

describe("snapshotCaseStore / restoreCaseStore", () => {
	test("round-trips a full case through JSON with ids, order, and states preserved", () => {
		const store = buildFullStore();
		const restored = roundTrip(store);

		expect(restored.caseRecord).toEqual(store.caseRecord);
		expect(restored.listEvidence()).toEqual(store.listEvidence());
		expect(restored.listToolRuns()).toEqual(store.listToolRuns());
		expect(restored.listEvents()).toEqual(store.listEvents());
		expect(restored.listEntities()).toEqual(store.listEntities());
		expect(restored.listLinks()).toEqual(store.listLinks());
		expect(restored.listFindings()).toEqual(store.listFindings());
		const confirmed = restored.listFindings()[0];
		expect(confirmed?.state).toBe("confirmed");
	});

	test("restored store accepts new records and enforces invariants", () => {
		const restored = roundTrip(buildFullStore());
		const evidence = restored.listEvidence()[0]!;

		const next = restored.registerEvidence({
			displayName: "second.img",
			hashes: { sha256: "b".repeat(64) },
			source: { kind: "disk-image", path: "/evidence/second.img" },
		});
		expect(next.id).not.toBe(evidence.id);

		// Orphan citation still fails after restore.
		expect(() =>
			restored.addEvent({
				evidenceId: next.id,
				dataType: "fs:file:ingested",
				sourceToolRun: "tool-run_missing" as never,
			}),
		).toThrow(/unknown tool run/i);
	});

	test("rejects an unsupported schema version", () => {
		const snapshot = snapshotCaseStore(buildFullStore());
		const bad = { ...snapshot, schemaVersion: 99 };
		expect(() => restoreCaseStore(bad as unknown as CaseSnapshot)).toThrow(/schema version 99/);
	});

	test("rejects an orphan event citation", () => {
		const snapshot = tamperedSnapshot();
		snapshot.events[0] = { ...snapshot.events[0]!, evidenceId: "evidence_missing" as never };
		expect(() => restoreCaseStore(snapshot)).toThrow(/unknown.*evidence_missing/);
	});

	test("rejects a confirmed finding without support", () => {
		const snapshot = tamperedSnapshot();
		snapshot.findings[0] = { ...snapshot.findings[0]!, supports: [] };
		expect(() => restoreCaseStore(snapshot)).toThrow(/confirmed requires cited supporting events/);
	});

	test("rejects duplicate evidence identifiers", () => {
		const snapshot = tamperedSnapshot();
		const [first] = snapshot.evidence;
		snapshot.evidence = [first!, { ...first! }];
		expect(() => restoreCaseStore(snapshot)).toThrow(/duplicate evidence id/);
	});

	test("rejects an invalid hash in restored evidence", () => {
		const snapshot = tamperedSnapshot();
		snapshot.evidence[0] = { ...snapshot.evidence[0]!, hashes: { sha256: "not-hex" } };
		expect(() => restoreCaseStore(snapshot)).toThrow(/sha256/);
	});

	test("rejects a tampered event data type", () => {
		const snapshot = tamperedSnapshot();
		snapshot.events[0] = { ...snapshot.events[0]!, dataType: "Not:Valid:Type" };
		expect(() => restoreCaseStore(snapshot)).toThrow(/data type/i);
	});

	test("snapshot file writes and reloads from disk", () => {
		const dir = mkdtempSync(join(tmpdir(), "aidi-snapshot-"));
		tempDirs.push(dir);
		const file = join(dir, "case.json");

		const store = buildFullStore();
		writeFileSync(file, JSON.stringify(snapshotCaseStore(store)));
		const restored = restoreCaseStore(JSON.parse(readFileSync(file, "utf8")) as CaseSnapshot);
		expect(restored.listFindings()[0]?.state).toBe("confirmed");
	});
});
