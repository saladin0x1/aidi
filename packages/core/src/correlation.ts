/**
 * Correlation queries: pure functions over stored records.
 *
 * After Velociraptor's VQL spirit, correlation is repeatable query, not
 * report post-processing. Every function takes plain lists from a case store
 * and returns derived structure; none of them mutate the store. When a
 * correlation should become part of the case graph, the caller adds entities,
 * links, or findings derived from the query result.
 */
import type { Entity, ForensicEvent } from "./index.ts";

export interface TimelineOptions {
	/** Inclusive lower bound in epoch milliseconds. */
	readonly fromMs?: number;
	/** Inclusive upper bound in epoch milliseconds. */
	readonly toMs?: number;
}

export interface TimelineResult {
	/** Timed events inside the range, sorted chronologically. */
	readonly events: readonly ForensicEvent[];
	/** Events without a usable timestamp; always reported, never dropped. */
	readonly untimed: readonly ForensicEvent[];
}

/**
 * The super timeline: timed events sorted by normalized epoch (stable on
 * ties by event id), untimed events reported separately.
 */
export function buildTimeline(
	events: readonly ForensicEvent[],
	options: TimelineOptions = {},
): TimelineResult {
	const timed: ForensicEvent[] = [];
	const untimed: ForensicEvent[] = [];
	for (const event of events) {
		if (event.timestamp === undefined) {
			untimed.push(event);
			continue;
		}
		const { epochMs } = event.timestamp;
		if (options.fromMs !== undefined && epochMs < options.fromMs) continue;
		if (options.toMs !== undefined && epochMs > options.toMs) continue;
		timed.push(event);
	}
	timed.sort((a, b) => a.timestamp!.epochMs - b.timestamp!.epochMs || (a.id < b.id ? -1 : 1));
	return { events: timed, untimed };
}

/** Key names treated as hash join keys. */
const HASH_KEY_NAMES = new Set(["sha256", "sha1", "md5", "hash", "ssdeep"]);

export interface HashCorrelationGroup {
	/** The entity key that matched, e.g. `sha256`. */
	readonly key: string;
	/** The shared hash value, lowercase. */
	readonly value: string;
	/** Distinct entities sharing the value. */
	readonly entities: readonly Entity[];
}

/**
 * The universal join: entities that share a hash value across sources, e.g.
 * the same file seen in ingest, in a disk extraction, dropped by a sample,
 * and carved from memory. Hash values are compared case-insensitively.
 */
export function correlateByHash(entities: readonly Entity[]): HashCorrelationGroup[] {
	const groups = new Map<string, Entity[]>();
	for (const entity of entities) {
		for (const [key, rawValue] of Object.entries(entity.keys)) {
			if (!HASH_KEY_NAMES.has(key)) continue;
			const value = rawValue.toLowerCase();
			const groupKey = `${key}=${value}`;
			const bucket = groups.get(groupKey);
			if (bucket) {
				if (!bucket.some((existing) => existing.id === entity.id)) bucket.push(entity);
			} else {
				groups.set(groupKey, [entity]);
			}
		}
	}
	const results: HashCorrelationGroup[] = [];
	for (const [groupKey, groupEntities] of groups) {
		if (groupEntities.length < 2) continue;
		const [key, value] = groupKey.split("=");
		results.push({ key, value, entities: groupEntities });
	}
	return results.sort((a, b) => b.entities.length - a.entities.length || a.value.localeCompare(b.value));
}

/** The data type contract for process spawn events. */
export const PROCESS_SPAWN_DATA_TYPE = "vm:process:spawn";

export interface ProcessTreeNode {
	readonly process: Entity;
	readonly children: readonly ProcessTreeNode[];
}

/**
 * Process trees derived from `vm:process:spawn` events whose attributes carry
 * `pid` and `parentPid` (numbers or strings). Process entities are matched by
 * their `pid` key. Processes whose parent is missing become roots, and
 * processes unreachable because of cycles are added as roots so no process is
 * silently dropped; cycles are broken at the first node revisited.
 */
export function buildProcessTrees(
	processes: readonly Entity[],
	events: readonly ForensicEvent[],
): ProcessTreeNode[] {
	const byPid = new Map<string, Entity>();
	for (const process of processes) {
		if (process.kind !== "process") continue;
		const pid = process.keys.pid;
		if (pid !== undefined) byPid.set(String(pid), process);
	}

	const children = new Map<string, string[]>(); // parent pid -> child pids
	const seen = new Set<string>(); // "parent>child" edges already recorded
	for (const event of events) {
		if (event.dataType !== PROCESS_SPAWN_DATA_TYPE) continue;
		const pid = attributePid(event.attributes.pid);
		const parentPid = attributePid(event.attributes.parentPid);
		if (pid === undefined || parentPid === undefined) continue;
		if (pid === parentPid) continue;
		if (!byPid.has(pid) || !byPid.has(parentPid)) continue;
		const edgeKey = `${parentPid}>${pid}`;
		if (seen.has(edgeKey)) continue;
		seen.add(edgeKey);
		const bucket = children.get(parentPid);
		if (bucket) bucket.push(pid);
		else children.set(parentPid, [pid]);
	}

	const isChild = new Set<string>();
	for (const childPids of children.values()) {
		for (const pid of childPids) isChild.add(pid);
	}
	const rootPids = [...byPid.keys()].filter((pid) => !isChild.has(pid));

	const emitted = new Set<string>();
	const build = (pid: string, ancestors: ReadonlySet<string>): ProcessTreeNode => {
		emitted.add(pid);
		const process = byPid.get(pid)!;
		const childNodes: ProcessTreeNode[] = [];
		for (const childPid of children.get(pid) ?? []) {
			if (ancestors.has(childPid)) continue; // cycle guard
			const nextAncestors = new Set(ancestors);
			nextAncestors.add(pid);
			childNodes.push(build(childPid, nextAncestors));
		}
		return { process, children: childNodes };
	};

	const trees = rootPids.map((pid) => build(pid, new Set()));
	// Cycle members unreachable from any root become roots themselves.
	for (const pid of byPid.keys()) {
		if (!emitted.has(pid)) trees.push(build(pid, new Set()));
	}
	return trees;
}

function attributePid(value: unknown): string | undefined {
	if (typeof value === "number" && Number.isInteger(value)) return String(value);
	if (typeof value === "string" && value.length > 0) return value;
	return undefined;
}
