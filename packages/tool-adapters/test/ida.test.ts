import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { copyForIda, discoverIda } from "../src/index.ts";

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "aidi-ida-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, text = "x") => {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
};

test("finds the newest IDA, the server, and the license, and says what is missing", () => {
	const where = { home: join(root, "home"), applications: join(root, "apps") };
	const serverDir = join(root, "server");
	const find = (license?: string) => discoverIda({ serverDir, license }, where);
	expect(find()).toMatchObject({ ok: false, reason: expect.stringContaining("no IDA") });
	for (const name of ["IDA Test 9.5", "IDA Test 9.10"]) put(`apps/${name}.app/Contents/MacOS/libidalib.dylib`);
	put("apps/IDA Old 8.4.app/Contents/MacOS/ida");
	expect(find()).toMatchObject({ ok: false, reason: expect.stringContaining("not set up") });
	put("server/.venv/bin/ida-mcp");
	expect(find()).toMatchObject({ ok: false, reason: expect.stringContaining("accept its terms") });
	put("home/.idapro/ida.reg");
	expect(find()).toMatchObject({ ok: false, reason: expect.stringContaining("/login ida") });
	const own = put("home/.idapro/a.hexlic");
	const chosen = put("home/Downloads/b.hexlic");
	expect(find(chosen)).toMatchObject({
		ok: true,
		setup: { app: join(root, "apps/IDA Test 9.10.app"), licenses: [chosen, own] },
	});
	expect(find(join(root, "gone.hexlic"))).toMatchObject({ setup: { licenses: [own] } });
});

test("IDA's copy is checked each time, and a changed one is replaced with its database", async () => {
	const frozen = put("case/files/sample", "program");
	mkdirSync(join(root, "case/working"));
	const first = await copyForIda(join(root, "case"), frozen, "folder/sample");
	const database = `${first.path}.i64`;
	writeFileSync(database, "analysis");
	expect(await copyForIda(join(root, "case"), frozen, "folder/sample")).toEqual(first);
	expect(readFileSync(database, "utf8")).toBe("analysis");

	writeFileSync(first.path, "changed");
	await copyForIda(join(root, "case"), frozen, "folder/sample");
	expect(readFileSync(first.path, "utf8")).toBe("program");
	expect(() => readFileSync(database)).toThrow();
	expect(readFileSync(frozen, "utf8")).toBe("program");
});
