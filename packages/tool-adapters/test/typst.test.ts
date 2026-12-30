import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { discoverTypst, drawPdf } from "../src/index.ts";

const FONTS = fileURLToPath(new URL("../../reporting/fonts/", import.meta.url));
const found = discoverTypst();

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folderWith(template: string, data: unknown = {}): string {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "aidi-typst-")));
	dirs.push(folder);
	writeFileSync(join(folder, "page.typ"), template);
	writeFileSync(join(folder, "data.json"), JSON.stringify(data));
	return folder;
}

const job = (folder: string, more: object = {}) => ({
	folder,
	template: "page.typ",
	output: "page.pdf",
	fontsDir: FONTS,
	inputs: {},
	writtenAt: Date.UTC(2026, 0, 2),
	...more,
});

test("says how to install Typst when it is missing or too old", () => {
	const folder = folderWith("");
	const answer = (version: string) => {
		writeFileSync(join(folder, "typst"), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
		return discoverTypst(folder);
	};
	expect(answer("typst 0.12.0 (abc)")).toEqual({ ok: false, reason: expect.stringMatching(/0\.13 or newer.*0\.12\.0/) });
	expect(answer("something else")).toEqual({ ok: false, reason: expect.stringMatching(/does not say which version/) });
	expect(answer("typst 0.13.1 (abc)")).toMatchObject({ ok: true, installation: { version: "0.13.1" } });
});

describe.skipIf(!found.ok)("Typst in its sandbox", () => {
	const draw = (folder: string, more?: object) => drawPdf(found.ok ? found.installation : (undefined as never), job(folder, more));

	test("draws a PDF, and the same one again", async () => {
		const folder = folderWith('#set text(font: "Space Grotesk")\n#sys.inputs.at("who") #json("data.json").text', { text: "é #read(\"x\")" });
		await draw(folder, { inputs: { who: "me" } });
		const first = readFileSync(join(folder, "page.pdf"));
		expect(first.subarray(0, 5).toString()).toBe("%PDF-");
		await draw(folder, { inputs: { who: "me" } });
		expect(readFileSync(join(folder, "page.pdf")).equals(first)).toBe(true);
	});

	test("reads nothing outside the report and the fonts", async () => {
		// Typst's own root check would stop the plain path, so the link tests the sandbox behind it.
		const secret = folderWith("", {});
		writeFileSync(join(secret, "secret.txt"), "secret");
		const folder = folderWith('#read("link.txt")');
		execFileSync("/bin/ln", ["-s", join(secret, "secret.txt"), join(folder, "link.txt")]);
		await expect(draw(folder)).rejects.toThrow(/could not draw.*(denied|not permitted)/s);
		await expect(draw(folderWith('#read("/../../../etc/hosts")'))).rejects.toThrow(/could not draw/);
		expect(existsSync(join(folder, "page.pdf"))).toBe(false);
	});

	test("cannot fetch a package", async () => {
		await expect(draw(folderWith('#import "@preview/example:0.1.0": *'))).rejects.toThrow(/could not draw/);
	});

	test("writes only the PDF", async () => {
		const folder = folderWith("hello");
		await draw(folder);
		expect(readdirSync(folder).sort()).toEqual(["data.json", "page.pdf", "page.typ"]);
		await expect(draw(folder, { output: "../page.pdf" })).rejects.toThrow(/plain file name/);
	});

	test("stops when it takes too long or the user stops it", async () => {
		const endless = folderWith("#let f(n) = { let i = 0; while true { i = calc.rem(i + 1, 7); if i == 9 { break } } }\n#f(1)");
		await expect(draw(endless, { timeoutMs: 1 })).rejects.toThrow(/stopped after/);
		await expect(draw(folderWith("x"), { signal: AbortSignal.abort() })).rejects.toThrow(/stopped by the user/);
	});
});
