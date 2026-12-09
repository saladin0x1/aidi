/**
 * The case: one investigation, one store.
 */
import type { CaseId } from "./ids.ts";
import { newCaseId } from "./ids.ts";
import { systemTimestamp } from "./timestamp.ts";
import type { ForensicTimestamp } from "./timestamp.ts";

export interface ForensicCase {
	readonly id: CaseId;
	readonly name: string;
	readonly description?: string;
	readonly createdAt: ForensicTimestamp;
}

export interface CreateCaseInput {
	readonly name: string;
	readonly description?: string;
	readonly id?: CaseId;
	readonly createdAt?: ForensicTimestamp;
}

/** Creates a case with a generated id and current time. */
export function createCase(input: CreateCaseInput): ForensicCase {
	if (input.name.trim().length === 0) {
		throw new TypeError("Case name must not be empty");
	}
	return {
		id: input.id ?? newCaseId(),
		name: input.name,
		description: input.description,
		createdAt: input.createdAt ?? systemTimestamp(Date.now()),
	};
}
