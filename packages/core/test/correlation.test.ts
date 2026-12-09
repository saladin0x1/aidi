import { describe, expect, it } from "vitest";
import {
	buildProcessTrees,
	buildTimeline,
	correlateByHash,
	createCase,
	forensicTimestamp,
	InMemoryCaseStore,
	type ForensicEvent,
} from "../src/index.ts";

const SHA = "a".repeat(64);

function timedEvent(store: InMemoryCaseStore, ms: number, dataType: string): ForensicEvent {
	const evidence = store.listEvidence()[0]!;
	const run = store.listToolRuns()[0]!;
	return store.addEvent({
		evidenceId: evidence.id,
		dataType,
		sourceToolRun: run.id,
		timestamp: forensicTimestamp({
			epochMs: ms,
			precision: "millisecond",
			timezoneSource: "assumed:UTC",
			raw: String(ms),
		}),
	});
}

function seededStore(): InMemoryCaseStore {
	const store = new InMemoryCaseStore(createCase({ name: "correlation" }), {
		now: () => 0,
	});
	store.registerEvidence({
		displayName: "e",
		hashes: { sha256: SHA },
		source: { kind: "file", path: "/e" },
	});
	store.recordToolRun({ tool: { name: "t", version: "1" } });
	return store;
}

describe("buildTimeline", () => {
	it("sorts timed events chronologically and separates untimed ones", () => {
		const store = seededStore();
		const early = timedEvent(store, 300, "fs:mft:record");
		const late = timedEvent(store, 100, "fs:mft:record");
		const untimed = store.addEvent({
			evidenceId: store.listEvidence()[0]!.id,
			dataType: "fs:mft:record",
			sourceToolRun: store.listToolRuns()[0]!.id,
		});
		const result = buildTimeline(store.listEvents());
		expect(result.events.map((event) => event.id)).toEqual([late.id, early.id]);
		expect(result.untimed.map((event) => event.id)).toEqual([untimed.id]);
	});

	it("filters by inclusive range", () => {
		const store = seededStore();
		const first = timedEvent(store, 100, "net:dns:query");
		const middle = timedEvent(store, 200, "net:dns:query");
		const last = timedEvent(store, 300, "net:dns:query");
		const result = buildTimeline(store.listEvents(), { fromMs: 100, toMs: 200 });
		expect(result.events.map((event) => event.id)).toEqual([first.id, middle.id]);
		expect(result.events).not.toContain(last);
	});
});

describe("correlateByHash", () => {
	it("joins entities sharing a sha256 across sources", () => {
		const store = seededStore();
		const ingest = store.addEntity({ kind: "file", keys: { sha256: SHA.toUpperCase(), name: "ingest" } });
		const dropped = store.addEntity({ kind: "file", keys: { sha256: SHA, name: "dropped" } });
		const other = store.addEntity({ kind: "file", keys: { sha256: "b".repeat(64), name: "other" } });
		const groups = correlateByHash(store.listEntities());
		expect(groups).toHaveLength(1);
		expect(groups[0]?.key).toBe("sha256");
		expect(groups[0]?.value).toBe(SHA);
		expect(groups[0]?.entities.map((entity) => entity.id).sort()).toEqual(
			[ingest.id, dropped.id].sort(),
		);
		expect(groups[0]?.entities).not.toContain(other);
	});

	it("ignores non-hash keys and single-entity values", () => {
		const store = seededStore();
		store.addEntity({ kind: "file", keys: { path: "/same", name: "one" } });
		store.addEntity({ kind: "file", keys: { path: "/same", name: "two" } });
		store.addEntity({ kind: "file", keys: { sha256: "c".repeat(64), name: "solo" } });
		expect(correlateByHash(store.listEntities())).toHaveLength(0);
	});
});

describe("buildProcessTrees", () => {
	it("builds trees from spawn events and keeps orphans as roots", () => {
		const store = seededStore();
		const evidence = store.listEvidence()[0]!;
		const run = store.listToolRuns()[0]!;
		const parent = store.addEntity({ kind: "process", keys: { pid: "100", name: "bash" } });
		const child = store.addEntity({ kind: "process", keys: { pid: "101", name: "sh" } });
		const grandchild = store.addEntity({ kind: "process", keys: { pid: "102", name: "curl" } });
		const orphan = store.addEntity({ kind: "process", keys: { pid: "900", name: "orphan" } });
		for (const [pid, parentPid] of [
			["101", "100"],
			["102", "101"],
		]) {
			store.addEvent({
				evidenceId: evidence.id,
				dataType: "vm:process:spawn",
				sourceToolRun: run.id,
				attributes: { pid, parentPid },
			});
		}
		const trees = buildProcessTrees(store.listEntities(), store.listEvents());
		// Two roots: pid 100 (tree parent) and pid 900 (orphan).
		expect(trees).toHaveLength(2);
		const rootPids = trees.map((tree) => tree.process.keys.pid).sort();
		expect(rootPids).toEqual(["100", "900"]);
		const main = trees.find((tree) => tree.process.id === parent.id)!;
		expect(main.children[0]?.process.id).toBe(child.id);
		expect(main.children[0]?.children[0]?.process.id).toBe(grandchild.id);
		const orphanTree = trees.find((tree) => tree.process.id === orphan.id)!;
		expect(orphanTree.children).toHaveLength(0);
	});

	it("breaks cycles instead of dropping processes", () => {
		const store = seededStore();
		const evidence = store.listEvidence()[0]!;
		const run = store.listToolRuns()[0]!;
		store.addEntity({ kind: "process", keys: { pid: "1", name: "a" } });
		store.addEntity({ kind: "process", keys: { pid: "2", name: "b" } });
		for (const [pid, parentPid] of [
			["2", "1"],
			["1", "2"],
		]) {
			store.addEvent({
				evidenceId: evidence.id,
				dataType: "vm:process:spawn",
				sourceToolRun: run.id,
				attributes: { pid, parentPid },
			});
		}
		const trees = buildProcessTrees(store.listEntities(), store.listEvents());
		const all = [...trees.flatMap((tree) => [tree, ...tree.children])];
		expect(all).toHaveLength(2); // both processes appear exactly once
	});

	it("ignores spawn events with missing pids or unknown processes", () => {
		const store = seededStore();
		const evidence = store.listEvidence()[0]!;
		const run = store.listToolRuns()[0]!;
		store.addEntity({ kind: "process", keys: { pid: "5", name: "known" } });
		store.addEvent({
			evidenceId: evidence.id,
			dataType: "vm:process:spawn",
			sourceToolRun: run.id,
			attributes: { pid: "6", parentPid: "5" }, // 6 has no entity
		});
		store.addEvent({
			evidenceId: evidence.id,
			dataType: "vm:process:exit", // not a spawn event
			sourceToolRun: run.id,
			attributes: { pid: "5", parentPid: "4" },
		});
		const trees = buildProcessTrees(store.listEntities(), store.listEvents());
		expect(trees).toHaveLength(1);
		expect(trees[0]?.children).toHaveLength(0);
	});
});
