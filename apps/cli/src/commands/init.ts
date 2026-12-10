/** `aidi-case init <dir> --name <name> [--description <text>]` */
import { createCase, InMemoryCaseStore } from "@aidi/core";
import { appendAudit } from "../audit.ts";
import { CliError } from "../cli-error.ts";
import { CASE_DIRECTORIES, initLayout, resolveCaseDir } from "../layout.ts";
import { saveCase } from "../persist.ts";

export interface InitArgs {
	readonly caseDir: string;
	readonly name: string;
	readonly description?: string;
}

export function runInit(args: InitArgs): void {
	const caseDir = resolveCaseDir(args.caseDir);
	initLayout(caseDir);
	const record = createCase({ name: args.name, description: args.description });
	const store = new InMemoryCaseStore(record);
	saveCase(caseDir, store);
	appendAudit(caseDir, {
		timestamp: new Date().toISOString(),
		actor: "user",
		action: "case-init",
		caseId: record.id,
	});
	console.log(`Case created: ${record.name} (${record.id})`);
	console.log(`Workspace: ${caseDir}`);
	console.log(`Layout: ${CASE_DIRECTORIES.join(", ")}`);
}
