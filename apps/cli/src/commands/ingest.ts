/** `aidi-case ingest <caseDir> <file>...` — hash-before-analysis registration. */
import { basename, resolve } from "node:path";
import { systemTimestamp, type EvidenceItem } from "@aidi/core";
import { appendAudit } from "../audit.ts";
import { CliError } from "../cli-error.ts";
import { hashFile } from "../hashing.ts";
import { assertCaseDir } from "../layout.ts";
import { loadCase, saveCase } from "../persist.ts";
import { formatBytes } from "../render.ts";
import { CLI_VERSION } from "../version.ts";

export interface IngestArgs {
	readonly caseDir: string;
	readonly files: readonly string[];
}

export async function runIngest(args: IngestArgs): Promise<void> {
	if (args.files.length === 0) {
		throw new CliError("ingest needs at least one file path");
	}
	const caseDir = assertCaseDir(args.caseDir);
	const store = loadCase(caseDir);

	for (const givenPath of args.files) {
		const filePath = resolve(givenPath);
		const hashed = await hashFile(filePath);

		// The tool run records the hashing action with its results.
		const run = store.recordToolRun({
			tool: { name: "aidi-case", version: CLI_VERSION, adapter: "hash" },
			args: {
				path: filePath,
				algorithms: "sha256,md5,sha1",
				sha256: hashed.hashes.sha256,
			},
			status: "completed",
		});

		// The source path is recorded exactly as supplied; the file itself is
		// only ever read, never modified or copied by this command.
		const evidence: EvidenceItem = store.registerEvidence({
			displayName: basename(filePath),
			hashes: hashed.hashes,
			sizeBytes: hashed.sizeBytes,
			source: {
				kind: "file",
				path: givenPath,
				acquiredBy: "user",
				acquiredAt: systemTimestamp(Date.now()),
			},
		});

		const event = store.addEvent({
			evidenceId: evidence.id,
			dataType: "fs:file:ingested",
			sourceToolRun: run.id,
			timestamp: systemTimestamp(Date.now()),
			timestampDesc: "hash_registered",
			attributes: {
				sha256: hashed.hashes.sha256,
				md5: hashed.hashes.md5,
				sha1: hashed.hashes.sha1,
				sizeBytes: hashed.sizeBytes,
			},
		});

		appendAudit(caseDir, {
			timestamp: new Date().toISOString(),
			actor: "user",
			action: "evidence-ingest",
			caseId: store.caseRecord.id,
			subject: evidence.id,
			details: { displayName: evidence.displayName, sha256: hashed.hashes.sha256 },
		});

		console.log(`Registered: ${evidence.displayName} (${evidence.id})`);
		console.log(`  sha256: ${hashed.hashes.sha256}`);
		console.log(`  size:   ${formatBytes(hashed.sizeBytes)}`);
		console.log(`  run:    ${run.id}  event: ${event.id}`);
	}

	saveCase(caseDir, store);
}
