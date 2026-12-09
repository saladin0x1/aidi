/**
 * Pathspec addressing for content inside evidence, after dfvfs.
 *
 * A pathspec locates content without assuming a filesystem: the evidence item
 * plus an ordered chain of segments (volume, directory, file, archive
 * member). Producers must resolve pathspecs; the store only records them.
 */
import type { EvidenceId } from "./ids.ts";

export interface PathSpec {
	readonly evidenceId: EvidenceId;
	readonly segments: readonly string[];
}

export function pathSpec(evidenceId: EvidenceId, segments: readonly string[]): PathSpec {
	if (segments.length === 0) {
		throw new TypeError("PathSpec needs at least one segment");
	}
	for (const segment of segments) {
		if (segment.length === 0) {
			throw new TypeError("PathSpec segments must not be empty");
		}
	}
	return { evidenceId, segments: [...segments] };
}

/** Renders a pathspec for logs and reports: `e:<evidenceId>:<segments joined by />`. */
export function formatPathSpec(spec: PathSpec): string {
	return `e:${spec.evidenceId}:${spec.segments.join("/")}`;
}
