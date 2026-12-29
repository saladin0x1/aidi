/** `aidi case init [dir] [--name <name>] [--description <text>]`: the case of a folder, without the question. */
import { CaseHome, readCase } from "@aidi/tool-adapters";
import { resolveCaseDir } from "../layout.ts";

export interface InitArgs {
	readonly folder: string;
	readonly name?: string;
	readonly description?: string;
}

export function runInit(args: InitArgs): void {
	const folder = resolveCaseDir(args.folder);
	const caseDir = new CaseHome().create(folder, {
		...(args.name === undefined ? {} : { name: args.name }),
		...(args.description === undefined ? {} : { description: args.description }),
	});
	const record = readCase(caseDir).caseRecord;
	console.log(`Case created: ${record.name} (${record.id})`);
	console.log(`Folder:  ${folder} (read, never changed)`);
	console.log(`Records: ${caseDir}`);
}
