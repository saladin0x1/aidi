import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createGrepTool } from "../src/core/tools/grep.ts";

// The permission gate only vets grep's `path` (the search root); it never sees the
// `glob` argument. Containment of a traversal glob therefore rests entirely on the
// adapter plane (ADR 0003): grep.ts spawns ripgrep with cwd = search root and
// searches ".", and ripgrep roots --glob at its own cwd (rg #11807), so a "../"
// glob cannot climb out. This test pins that behaviour so a future refactor -- e.g.
// passing an absolute search path instead of "." + cwd -- cannot silently reopen it.
describe("grep glob containment", () => {
	// Layout: <root>/work is searchable; <root>/secret is a sibling, off-limits.
	const root = mkdtempSync(join(tmpdir(), "aidi-grep-glob-"));
	const work = join(root, "work");
	const secret = join(root, "secret");
	mkdirSync(work);
	mkdirSync(secret);
	writeFileSync(join(work, "note.txt"), "benign content\n");
	writeFileSync(join(secret, "flag.txt"), "GREP_GLOB_FLAG_7f3a\n");
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	it.each(["../secret/*", "../secret/flag.txt", "../../**/flag.txt", "**/../secret/*"])(
		"a traversal glob %s cannot reach a sibling of the search root",
		async (glob) => {
			const tool = createGrepTool(work);
			let body = "";
			try {
				const result = await tool.execute("grep", { pattern: "GREP_GLOB_FLAG_7f3a", glob });
				body = JSON.stringify(result.content);
			} catch {
				// ripgrep rejecting the traversal glob outright is also containment.
				return;
			}
			expect(body).not.toContain("GREP_GLOB_FLAG_7f3a");
			expect(body).not.toContain("flag.txt");
		},
	);

	// Control: the same pattern IS found inside the root, so the matches above prove
	// containment rather than a search that silently found nothing.
	it("still finds the pattern when it lives inside the search root", async () => {
		writeFileSync(join(work, "inside.txt"), "GREP_GLOB_FLAG_7f3a\n");
		const tool = createGrepTool(work);
		const result = await tool.execute("grep", { pattern: "GREP_GLOB_FLAG_7f3a" });
		expect(JSON.stringify(result.content)).toContain("inside.txt");
	});
});
