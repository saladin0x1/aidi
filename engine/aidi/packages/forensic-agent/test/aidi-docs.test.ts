import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getDocsPath, getReadmePath } from "../src/config.ts";
import { buildSystemPrompt } from "../src/core/system-prompt.ts";
import { CODEMODE_DOCS_PATH } from "../src/extensions/codemode/tool.ts";

const packageRoot = resolve(import.meta.dirname, "..");
/** The repository's own docs/, which source comments also cite. */
const repositoryDocs = resolve(packageRoot, "../../../../docs");

describe("documentation the engine points to", () => {
	it("exists at every path the system prompt names", () => {
		const prompt = buildSystemPrompt({ cwd: packageRoot });
		const index = join(getDocsPath(), "index.md");
		for (const path of [getReadmePath(), getDocsPath()]) {
			expect(prompt).toContain(path);
			expect(existsSync(path), path).toBe(true);
		}
		expect(prompt).toContain("docs/index.md");
		expect(existsSync(index), index).toBe(true);
	});

	it("covers every topic the system prompt names", () => {
		const index = readFileSync(join(getDocsPath(), "index.md"), "utf8");
		const pages = ["harness", "forensic-policy", "tools", "sessions", "providers", "extensions", "mcp", "security"];
		for (const page of pages) expect(index).toContain(`(${page}.md)`);
	});

	it("exists for every docs page named in source strings and comments", () => {
		const missing = globSync("src/**/*.ts", { cwd: packageRoot }).flatMap((file) => {
			const source = readFileSync(join(packageRoot, file), "utf8");
			const named = [
				...source.matchAll(/(?<![\w/])docs\/([\w-]+\.md)/g),
				...source.matchAll(/getDocsPath\(\), "([\w-]+\.md)"/g),
			];
			return named
				.map((match) => match[1])
				.filter((page) => ![getDocsPath(), repositoryDocs].some((folder) => existsSync(join(folder, page))));
		});
		expect(missing).toEqual([]);
	});

	it("has the code mode sections that error messages cite", () => {
		const page = readFileSync(CODEMODE_DOCS_PATH, "utf8");
		expect(page).toMatch(/^#+ Classify$/m);
		expect(page).toMatch(/^#+ Generate images$/m);
	});
});
