import { describe, expect, it } from "vitest";
import {
	createCase,
	type EntityId,
	type EventId,
	type EvidenceId,
	forensicTimestamp,
	type IdFactory,
	InMemoryCaseStore,
	systemTimestamp,
	type ToolRunId,
} from "../src/index.ts";

const SHA = "a".repeat(64);
const SHA2 = "b".repeat(64);

/** Deterministic identifiers: `prefix-1`, `prefix-2`, ... */
const sequentialIds: IdFactory = (() => {
	let counter = 0;
	return (prefix: string) => `${prefix}-${++counter}`;
})();

function makeStore(): InMemoryCaseStore {
	return new InMemoryCaseStore(createCase({ name: "Test case" }), {
		idFactory: sequentialIds,
		now: () => 1_000,
	});
}

function seededStore(): { store: InMemoryCaseStore; evidenceId: EvidenceId; toolRunId: ToolRunId } {
	const store = makeStore();
	const evidence = store.registerEvidence({
		displayName: "sample.bin",
		hashes: { sha256: SHA },
		source: { kind: "file", path: "/cases/sample.bin" },
	});
	const run = store.recordToolRun({
		tool: { name: "aidi-kit", version: "0.1.0", adapter: "identify" },
		args: { evidence: evidence.id },
	});
	return { store, evidenceId: evidence.id, toolRunId: run.id };
}

describe("hash-first invariant", () => {
	it("rejects evidence without a SHA-256", () => {
		const store = makeStore();
		expect(() =>
			store.registerEvidence({
				displayName: "x",
				// biome-ignore lint/suspicious/noExplicitAny: missing sha256 on purpose
				hashes: {} as never,
				source: { kind: "file", path: "/x" },
			}),
		).toThrow(TypeError);
	});

	it("rejects malformed hashes and normalizes case", () => {
		const store = makeStore();
		expect(() =>
			store.registerEvidence({
				displayName: "x",
				hashes: { sha256: "xyz" },
				source: { kind: "file", path: "/x" },
			}),
		).toThrow(TypeError);
		const item = store.registerEvidence({
			displayName: "x",
			hashes: { sha256: SHA.toUpperCase() },
			source: { kind: "file", path: "/x" },
		});
		expect(item.hashes.sha256).toBe(SHA);
	});

	it("records registration time and acquisition source", () => {
		const store = makeStore();
		const item = store.registerEvidence({
			displayName: "img",
			hashes: { sha256: SHA },
			source: {
				kind: "disk-image",
				path: "/cases/img.dd",
				acquiredBy: "analyst",
				acquiredAt: systemTimestamp(500),
			},
		});
		expect(item.registeredAt.epochMs).toBe(1_000);
		expect(item.source.kind).toBe("disk-image");
	});
});

describe("referential integrity", () => {
	it("rejects events for unknown evidence", () => {
		const store = makeStore();
		const run = store.recordToolRun({
			tool: { name: "t", version: "1" },
		});
		expect(() =>
			store.addEvent({
				evidenceId: "evidence-999" as EvidenceId,
				dataType: "fs:mft:record",
				sourceToolRun: run.id,
			}),
		).toThrow(/unknown evidence/);
	});

	it("rejects events citing an unknown tool run", () => {
		const { store, evidenceId } = seededStore();
		expect(() =>
			store.addEvent({
				evidenceId,
				dataType: "fs:mft:record",
				sourceToolRun: "tool-run-999" as ToolRunId,
			}),
		).toThrow(/unknown tool run/);
	});

	it("rejects invalid data types and mismatched pathspecs", () => {
		const { store, evidenceId, toolRunId } = seededStore();
		expect(() =>
			store.addEvent({ evidenceId, dataType: "not-a-type", sourceToolRun: toolRunId }),
		).toThrow(TypeError);
		expect(() =>
			store.addEvent({
				evidenceId,
				dataType: "fs:mft:record",
				sourceToolRun: toolRunId,
				// pathspec addresses other evidence
				// biome-ignore lint/suspicious/noExplicitAny: constructing an invalid pathspec
				pathSpec: { evidenceId: "evidence-999", segments: ["x"] } as never,
			}),
		).toThrow(/same evidence/);
	});

	it("rejects links with unknown endpoints or unknown deriving events", () => {
		const { store, evidenceId, toolRunId } = seededStore();
		const entity = store.addEntity({ kind: "file", keys: { sha256: SHA } });
		const event = store.addEvent({
			evidenceId,
			dataType: "fs:mft:record",
			sourceToolRun: toolRunId,
		});
		expect(() =>
			store.addLink({
				from: entity.id,
				to: "entity-999" as EntityId,
				relation: "same_hash",
				derivedFrom: [event.id],
			}),
		).toThrow(/unknown entity/);
		expect(() =>
			store.addLink({
				from: entity.id,
				to: entity.id,
				relation: "same_hash",
				derivedFrom: ["event-999" as EventId],
			}),
		).toThrow(/different entities/);
	});
});

describe("evidence-vs-claims states", () => {
	it("records an unsupported claim as claimed", () => {
		const store = makeStore();
		const finding = store.addFinding({
			claim: "The sample phones home",
			confidence: "low",
		});
		expect(finding.state).toBe("claimed");
	});

	it("records a supported claim as recorded", () => {
		const { store, evidenceId, toolRunId } = seededStore();
		const event = store.addEvent({
			evidenceId,
			dataType: "net:dns:query",
			sourceToolRun: toolRunId,
			attributes: { domain: "evil.example" },
		});
		const finding = store.addFinding({
			claim: "The sample resolved evil.example",
			confidence: "medium",
			supports: [event.id],
			toolRuns: [toolRunId],
		});
		expect(finding.state).toBe("recorded");
	});

	it("refuses confirmed state without support", () => {
		const store = makeStore();
		expect(() =>
			store.addFinding({ claim: "x", confidence: "high", state: "confirmed" }),
		).toThrow(/requires cited supporting events/);
	});

	it("only human review confirms or disproves, and only recorded findings", () => {
		const { store, evidenceId, toolRunId } = seededStore();
		const event = store.addEvent({
			evidenceId,
			dataType: "net:dns:query",
			sourceToolRun: toolRunId,
		});
		const claimed = store.addFinding({ claim: "no support", confidence: "low" });
		expect(() => store.setFindingState(claimed.id, "confirmed")).toThrow(/transition/);

		const recorded = store.addFinding({
			claim: "supported",
			confidence: "medium",
			supports: [event.id],
		});
		expect(store.setFindingState(recorded.id, "confirmed").state).toBe("confirmed");
		expect(store.setFindingState(recorded.id, "disproved").state).toBe("disproved");
	});
});

describe("tool run lifecycle", () => {
	it("finalizes a run with status and end time", () => {
		const store = makeStore();
		const run = store.recordToolRun({
			tool: { name: "yara", version: "4.5" },
			status: "running",
		});
		expect(run.status).toBe("running");
		const finished = store.finishToolRun(run.id, { status: "truncated", error: "output cap" });
		expect(finished.status).toBe("truncated");
		expect(finished.error).toBe("output cap");
		expect(finished.endedAt?.epochMs).toBe(1_000);
		expect(store.getToolRun(run.id)?.status).toBe("truncated");
	});
});

describe("events keep normalized shape", () => {
	it("stores timestamp, description, attributes, and producing run", () => {
		const { store, evidenceId, toolRunId } = seededStore();
		const event = store.addEvent({
			evidenceId,
			dataType: "macos:quarantine:entry",
			sourceToolRun: toolRunId,
			timestamp: forensicTimestamp({
				epochMs: 100,
				precision: "second",
				timezoneSource: "artifact:embedded",
				raw: "2026-12-01 10:00:00",
			}),
			timestampDesc: "file_downloaded",
			attributes: { agent: "Safari", url: "https://example.com/x" },
		});
		expect(store.getEvent(event.id)?.attributes).toEqual({
			agent: "Safari",
			url: "https://example.com/x",
		});
		expect(store.listEvents()).toHaveLength(1);
	});
});
