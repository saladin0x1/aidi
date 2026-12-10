/**
 * Snapshot persistence: the bridge between the in-memory store and the
 * case.json envelope on disk.
 *
 * Restoring re-validates every invariant, so a corrupted or hand-edited
 * case file fails closed. Saves are atomic: write a temp file, then rename.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import {
	type CaseSnapshot,
	type CaseStore,
	InMemoryCaseStore,
	restoreCaseStore,
	snapshotCaseStore,
} from "@aidi/core";
import { CliError } from "./cli-error.ts";
import { caseFilePath } from "./layout.ts";

export function loadCase(caseDir: string): InMemoryCaseStore {
	const file = caseFilePath(caseDir);
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new CliError(`${file} is not readable JSON: ${(error as Error).message}`);
	}
	try {
		return restoreCaseStore(parsed as CaseSnapshot);
	} catch (error) {
		throw new CliError(`${file} is not a valid Aïdi case: ${(error as Error).message}`);
	}
}

export function saveCase(caseDir: string, store: CaseStore): void {
	const file = caseFilePath(caseDir);
	const temp = `${file}.tmp`;
	writeFileSync(temp, `${JSON.stringify(snapshotCaseStore(store), null, "\t")}\n`);
	renameSync(temp, file);
}
