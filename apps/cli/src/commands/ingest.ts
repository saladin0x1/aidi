/**
 * `aidi case ingest <file>...`: registers files before anything reads them.
 *
 * In a folder's case the files are also frozen, exactly as when the agent
 * reads them (ADR 0009). In the earlier layout only the path and hashes are
 * recorded, as before.
 */
import { basename, resolve } from "node:path";
import { type EvidenceItem, systemTimestamp } from "@aidi/core";
import { appendCaseAudit, CaseEvidence, caseFolder, updateCase } from "@aidi/tool-adapters";
import { CliError } from "../cli-error.ts";
import { hashFile } from "../hashing.ts";
import { assertCaseDir } from "../layout.ts";
import { formatBytes } from "../render.ts";
import { CLI_VERSION } from "../version.ts";

export interface IngestArgs {
	readonly caseDir: string;
	readonly files: readonly string[];
}

const TOOL = { name: "aidi-case", version: CLI_VERSION, adapter: "hash" };

function printRegistered(item: EvidenceItem): void {
	console.log(`Registered: ${item.displayName} (${item.id})`);
	console.log(`  sha256: ${item.hashes.sha256}`);
	console.log(`  size:   ${formatBytes(item.sizeBytes ?? 0)}`);
}

export async function runIngest(args: IngestArgs): Promise<void> {
	if (args.files.length === 0) {
		throw new CliError("ingest needs at least one file path");
	}
	const caseDir = assertCaseDir(args.caseDir);
	const folder = caseFolder(caseDir);
	if (folder === undefined) {
		for (const file of args.files) printRegistered(await recordByPath(caseDir, file));
		return;
	}
	const files = new CaseEvidence(caseDir, folder);
	for (const file of args.files) {
		const survey = await files.surveyFile(file);
		if (survey.registered > 0) {
			console.log(`Already registered: ${file}`);
			continue;
		}
		const { evidence, failed } = await files.register(survey, { actor: "user", tool: TOOL });
		const problem = failed[0];
		if (problem) throw new CliError(`cannot register ${problem.name}: ${problem.reason}`);
		for (const item of evidence) printRegistered(item);
	}
}

/** The earlier layout: the source path is recorded exactly as supplied, and no copy is kept. */
async function recordByPath(caseDir: string, givenPath: string): Promise<EvidenceItem> {
	const path = resolve(givenPath);
	const { hashes, sizeBytes } = await hashFile(path);
	const now = () => systemTimestamp(Date.now());
	const { item, caseId } = await updateCase(caseDir, (store) => {
		const run = store.recordToolRun({
			tool: TOOL,
			args: { path, algorithms: "sha256,md5,sha1", sha256: hashes.sha256 },
			status: "completed",
		});
		const evidence = store.registerEvidence({
			displayName: basename(path),
			hashes,
			sizeBytes,
			source: { kind: "file", path: givenPath, acquiredBy: "user", acquiredAt: now() },
		});
		store.addEvent({
			evidenceId: evidence.id,
			dataType: "fs:file:ingested",
			sourceToolRun: run.id,
			timestamp: now(),
			timestampDesc: "hash_registered",
			attributes: { ...hashes, sizeBytes },
		});
		return { item: evidence, caseId: store.caseRecord.id };
	});
	appendCaseAudit(caseDir, {
		timestamp: new Date().toISOString(),
		actor: "user",
		action: "evidence-ingest",
		caseId,
		subject: item.id,
		details: { displayName: item.displayName, sha256: hashes.sha256 },
	});
	return item;
}
