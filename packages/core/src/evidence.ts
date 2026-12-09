/**
 * Evidence items: registered originals with hashes.
 *
 * Registration is the only way an evidence item exists, and registration
 * requires a SHA-256 — the hash-first invariant. Everything else in the case
 * store refers to evidence by identifier.
 */
import type { EvidenceId } from "./ids.ts";
import type { ForensicTimestamp } from "./timestamp.ts";

export interface Hashes {
	readonly sha256: string;
	readonly md5?: string;
	readonly sha1?: string;
}

export type EvidenceKind =
	| "file"
	| "directory"
	| "disk-image"
	| "memory-image"
	| "archive"
	| "other";

export interface EvidenceSource {
	readonly kind: EvidenceKind;
	readonly path: string;
	readonly acquiredBy?: string;
	readonly acquiredAt?: ForensicTimestamp;
}

export interface EvidenceItem {
	readonly id: EvidenceId;
	readonly displayName: string;
	readonly hashes: Hashes;
	readonly sizeBytes?: number;
	readonly source: EvidenceSource;
	readonly description?: string;
	readonly registeredAt: ForensicTimestamp;
}

export interface RegisterEvidenceInput {
	readonly displayName: string;
	readonly hashes: Hashes;
	readonly sizeBytes?: number;
	readonly source: EvidenceSource;
	readonly description?: string;
}

const HEX = /^[0-9a-f]+$/;

function normalizeHash(name: string, value: string, expectedLength: number): string {
	const normalized = value.toLowerCase();
	if (!HEX.test(normalized) || normalized.length !== expectedLength) {
		throw new TypeError(
			`Invalid ${name} hash: expected ${expectedLength} lowercase hex characters`,
		);
	}
	return normalized;
}

/** Normalizes and validates hashes; SHA-256 is mandatory. */
export function normalizeHashes(hashes: Hashes): Hashes {
	return {
		sha256: normalizeHash("sha256", hashes.sha256, 64),
		md5: hashes.md5 === undefined ? undefined : normalizeHash("md5", hashes.md5, 32),
		sha1: hashes.sha1 === undefined ? undefined : normalizeHash("sha1", hashes.sha1, 40),
	};
}

/** Validates evidence registration input; throws with a field-specific message. */
export function validateEvidenceInput(input: RegisterEvidenceInput): void {
	if (input.displayName.trim().length === 0) {
		throw new TypeError("Evidence displayName must not be empty");
	}
	if (input.source.path.length === 0) {
		throw new TypeError("Evidence source path must not be empty");
	}
	normalizeHashes(input.hashes);
	if (input.sizeBytes !== undefined && (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 0)) {
		throw new TypeError("Evidence sizeBytes must be a non-negative integer");
	}
}
