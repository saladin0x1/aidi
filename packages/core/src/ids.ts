/**
 * Typed identifiers for case records.
 *
 * Every record in a case store is addressed by a prefixed identifier. The
 * prefix makes identifiers self-describing in logs and reports; the brand
 * makes them non-interchangeable in TypeScript. Identifiers are opaque
 * strings: nothing may be parsed out of them beyond the prefix.
 */
import { randomUUID } from "node:crypto";

type Branded<K extends string> = string & { readonly __brand: K };

export type CaseId = Branded<"case">;
export type EvidenceId = Branded<"evidence">;
export type ToolRunId = Branded<"tool-run">;
export type EventId = Branded<"event">;
export type EntityId = Branded<"entity">;
export type LinkId = Branded<"link">;
export type FindingId = Branded<"finding">;

/** Creates identifiers as `<prefix>_<24 hex chars>`. Injectable for tests. */
export type IdFactory = (prefix: string) => string;

/** The default identifier factory, based on random UUIDs. */
export function randomIdFactory(): IdFactory {
	return (prefix) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

function makeId(prefix: string): string {
	return randomIdFactory()(prefix);
}

export function newCaseId(): CaseId {
	return makeId("case") as CaseId;
}

export function newEvidenceId(): EvidenceId {
	return makeId("evidence") as EvidenceId;
}

export function newToolRunId(): ToolRunId {
	return makeId("tool-run") as ToolRunId;
}

export function newEventId(): EventId {
	return makeId("event") as EventId;
}

export function newEntityId(): EntityId {
	return makeId("entity") as EntityId;
}

export function newLinkId(): LinkId {
	return makeId("link") as LinkId;
}

export function newFindingId(): FindingId {
	return makeId("finding") as FindingId;
}
