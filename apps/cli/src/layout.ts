/**
 * Which case a command works on (ADR 0009): the case of a folder, a case
 * directory named directly, or a folder in the earlier layout that holds its
 * own `case.json`.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { CaseHome } from "@aidi/tool-adapters";
import { CliError } from "./cli-error.ts";

/** Resolves a user-supplied directory; relative paths resolve against cwd. */
export function resolveCaseDir(caseDir: string): string {
	if (caseDir.trim().length === 0) {
		throw new CliError("case directory must not be empty");
	}
	return resolve(caseDir);
}

/** The directory that holds the case's records. Fails closed when the folder has no confirmed case. */
export function assertCaseDir(given: string): string {
	const folder = resolveCaseDir(given);
	if (existsSync(join(folder, "case.json"))) return folder;
	const location = new CaseHome().locate(folder);
	switch (location.kind) {
		case "found":
		case "own":
			return location.caseDir;
		case "moved":
			throw new CliError(`${folder} was a case at ${location.previousPath}; start aidi there to confirm that it is the same one`);
		case "replaced":
			throw new CliError(`${folder} is not the folder its case was made for; start aidi there to choose what to do`);
		case "refused":
			throw new CliError(`not an Aïdi case: ${location.reason}`);
		case "none":
			throw new CliError(`not an Aïdi case: ${folder} (start aidi there, or run: aidi case init)`);
	}
}

export function reportFilePath(caseDir: string): string {
	return join(caseDir, "reports", "case-summary.md");
}
