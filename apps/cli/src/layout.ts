/**
 * Case workspace layout: where a case's files live.
 *
 * The layout follows docs/architecture.md. Analysis output never lands next
 * to the source evidence; derived data stays inside the case workspace's
 * own subdirectories.
 */
import { existsSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { CliError } from "./cli-error.ts";

export const CASE_FILE = "case.json";

export const CASE_DIRECTORIES = ["evidence", "derived", "audit", "indexes", "reports", "working"] as const;

/** Resolves a user-supplied case directory; relative paths resolve against cwd. */
export function resolveCaseDir(caseDir: string): string {
	if (caseDir.trim().length === 0) {
		throw new CliError("case directory must not be empty");
	}
	return isAbsolute(caseDir) ? resolve(caseDir) : resolve(process.cwd(), caseDir);
}

/** Creates the workspace directories. Refuses to touch an existing case. */
export function initLayout(caseDir: string): void {
	if (existsSync(join(caseDir, CASE_FILE))) {
		throw new CliError(`refusing to initialize: ${join(caseDir, CASE_FILE)} already exists`);
	}
	for (const dir of CASE_DIRECTORIES) {
		mkdirSync(join(caseDir, dir), { recursive: true });
	}
}

/** Verifies the directory is an initialized case; returns the resolved path. */
export function assertCaseDir(caseDir: string): string {
	const resolved = resolveCaseDir(caseDir);
	const caseFile = join(resolved, CASE_FILE);
	if (!existsSync(caseFile)) {
		throw new CliError(`not an Aïdi case (missing ${caseFile})`);
	}
	if (!statSync(caseFile).isFile()) {
		throw new CliError(`${caseFile} is not a regular file`);
	}
	return resolved;
}

export function caseFilePath(caseDir: string): string {
	return join(caseDir, CASE_FILE);
}

export function auditFilePath(caseDir: string): string {
	return join(caseDir, "audit", "audit.jsonl");
}

export function reportFilePath(caseDir: string): string {
	return join(caseDir, "reports", "case-summary.md");
}
