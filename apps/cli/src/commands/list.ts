/** `aidi-case list <caseDir>` — evidence table and record counts. */
import { readCase } from "@aidi/tool-adapters";
import { assertCaseDir } from "../layout.ts";
import { formatBytes, renderTable } from "../render.ts";

export interface ListArgs {
	readonly caseDir: string;
}

export function runList(args: ListArgs): void {
	const caseDir = assertCaseDir(args.caseDir);
	const store = readCase(caseDir);

	const rows = store.listEvidence().map((item) => [
		item.id,
		item.displayName,
		item.hashes.sha256.slice(0, 16),
		item.sizeBytes === undefined ? "-" : formatBytes(item.sizeBytes),
	]);
	console.log(renderTable(["EVIDENCE", "NAME", "SHA-256 (16)", "SIZE"], rows));
	console.log(
		`\n${store.listEvidence().length} evidence, ${store.listToolRuns().length} tool runs, ${store.listEvents().length} events, ${store.listFindings().length} findings`,
	);
}
