/** `aidi-case status <caseDir>` — case summary, findings, tool runs. */
import { formatTimestamp } from "@aidi/core";
import { readCase } from "@aidi/tool-adapters";
import { assertCaseDir } from "../layout.ts";
import { formatBytes, renderTable, truncate } from "../render.ts";

export interface StatusArgs {
	readonly caseDir: string;
}

export function runStatus(args: StatusArgs): void {
	const caseDir = assertCaseDir(args.caseDir);
	const store = readCase(caseDir);
	const record = store.caseRecord;

	console.log(`Case: ${record.name} (${record.id})`);
	if (record.description) console.log(`Description: ${record.description}`);
	console.log(`Created: ${formatTimestamp(record.createdAt)}`);
	console.log(`Workspace: ${caseDir}\n`);

	const evidence = store.listEvidence().map((item) => [
		item.id,
		item.displayName,
		item.hashes.sha256.slice(0, 16),
		item.sizeBytes === undefined ? "-" : formatBytes(item.sizeBytes),
	]);
	console.log(renderTable(["EVIDENCE", "NAME", "SHA-256 (16)", "SIZE"], evidence));

	const eventsByType = new Map<string, number>();
	for (const event of store.listEvents()) {
		eventsByType.set(event.dataType, (eventsByType.get(event.dataType) ?? 0) + 1);
	}
	console.log(
		"\nEvents:",
		[...eventsByType.entries()].map(([type, count]) => `${type} x${count}`).join(", ") || "(none)",
	);

	const toolRuns = store.listToolRuns().map((run) => [
		run.id,
		`${run.tool.name} ${run.tool.version}${run.tool.adapter ? ` (${run.tool.adapter})` : ""}`,
		run.status,
	]);
	console.log(`\n${renderTable(["TOOL RUN", "TOOL", "STATUS"], toolRuns)}`);

	const findings = store.listFindings().map((finding) => [
		finding.id,
		finding.state,
		finding.confidence,
		truncate(finding.claim, 64),
	]);
	console.log(`\n${renderTable(["FINDING", "STATE", "CONF", "CLAIM"], findings)}`);
}
