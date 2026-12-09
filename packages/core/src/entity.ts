/**
 * Entities and links: the correlation graph.
 *
 * Entities are files, processes, users, network endpoints, applications, and
 * hosts, keyed by stable identifiers (hashes, paths, pids, addresses). Links
 * connect entities and cite the events they were derived from, so every
 * relationship in the graph is traceable to recorded evidence.
 */
import type { EntityId, EventId, LinkId } from "./ids.ts";

export type EntityKind =
	| "file"
	| "process"
	| "user"
	| "network"
	| "application"
	| "host";

export interface Entity {
	readonly id: EntityId;
	readonly kind: EntityKind;
	/**
	 * Stable keys, e.g. `{ sha256, path, name }` for a file or
	 * `{ pid, host }` for a process. Hash keys are the universal join key.
	 */
	readonly keys: Readonly<Record<string, string>>;
	readonly displayName?: string;
}

export interface EntityLink {
	readonly id: LinkId;
	readonly from: EntityId;
	readonly to: EntityId;
	/** Relation name, e.g. `same_hash`, `parent_of`, `wrote`, `downloaded_by`. */
	readonly relation: string;
	/** Events this link was derived from. */
	readonly derivedFrom: readonly EventId[];
}

export interface AddEntityInput {
	readonly kind: EntityKind;
	readonly keys: Readonly<Record<string, string>>;
	readonly displayName?: string;
}

export interface AddLinkInput {
	readonly from: EntityId;
	readonly to: EntityId;
	readonly relation: string;
	readonly derivedFrom: readonly EventId[];
}

const ENTITY_KINDS: readonly EntityKind[] = [
	"file",
	"process",
	"user",
	"network",
	"application",
	"host",
];

const KEY_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
const RELATION_PATTERN = /^[a-z][a-z0-9_]*$/;

export function validateEntityInput(input: AddEntityInput): void {
	if (!ENTITY_KINDS.includes(input.kind)) {
		throw new TypeError(`Unknown entity kind: ${input.kind}`);
	}
	const names = Object.keys(input.keys);
	if (names.length === 0) {
		throw new TypeError("Entity needs at least one key");
	}
	for (const name of names) {
		if (!KEY_NAME_PATTERN.test(name)) {
			throw new TypeError(`Invalid entity key name: ${JSON.stringify(name)}`);
		}
		if (input.keys[name]?.length === 0) {
			throw new TypeError(`Entity key ${name} must not be empty`);
		}
	}
}

export function validateLinkInput(input: AddLinkInput): void {
	if (!RELATION_PATTERN.test(input.relation)) {
		throw new TypeError(`Invalid link relation: ${JSON.stringify(input.relation)}`);
	}
	if (input.from === input.to) {
		throw new TypeError("Entity link must connect two different entities");
	}
}
