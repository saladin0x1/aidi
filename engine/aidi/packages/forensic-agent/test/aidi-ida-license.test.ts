import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	completeLicensePath,
	findIdaLicenses,
	idaSettings,
	saveIdaLicense,
	typedPath,
} from "../src/extensions/aidi/ida-license.ts";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "aidi-ida-"));
	mkdirSync(join(home, "Downloads"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const LICENSE = JSON.stringify({ header: {}, payload: { email: "owner@example.invalid" }, signature: "s" });
function put(name: string, text: string, at = 1): string {
	const path = join(home, "Downloads", name);
	writeFileSync(path, text);
	utimesSync(path, at, at);
	return path;
}

test("finds license files in Downloads, newest first, and nothing else", () => {
	const old = put("idafree.hexlic", LICENSE, 1);
	const recent = put("idapro.hexlic", LICENSE, 2);
	put("holiday.png", "x");
	mkdirSync(join(home, "Downloads", "folder.hexlic"));
	expect(findIdaLicenses(home)).toEqual([recent, old]);
	expect(findIdaLicenses(join(home, "nowhere"))).toEqual([]);
});

test("remembers the path only, readable by the user alone", () => {
	const path = put("idapro.hexlic", LICENSE);
	expect(idaSettings(home).licensePath).toBeUndefined();
	expect(saveIdaLicense(path, home)).toBe(path);
	expect(idaSettings(home).licensePath).toBe(path);
	const saved = join(home, ".aidi", "ida.json");
	expect(JSON.parse(readFileSync(saved, "utf8"))).toEqual({ schemaVersion: 1, licensePath: path });
	expect(statSync(saved).mode & 0o777).toBe(0o600);

	// Another choice in the same file survives.
	writeFileSync(saved, JSON.stringify({ schemaVersion: 1, serverDir: "/opt/ida-mcp" }));
	saveIdaLicense(path, home);
	expect(idaSettings(home)).toEqual({ licensePath: path, serverDir: "/opt/ida-mcp" });
});

test("refuses other files without showing what is in them", () => {
	const secret = "owner@example.invalid";
	for (const path of [
		put("broken.hexlic", `{"email": "${secret}"`),
		put("other.hexlic", JSON.stringify({ email: secret })),
		put("list.hexlic", "null"),
		put("big.hexlic", "x".repeat(100_000)),
		put("key.txt", LICENSE),
		join(home, "Downloads", "missing.hexlic"),
		join(home, "Downloads"),
		"idapro.hexlic",
	]) {
		let reason = "";
		try {
			saveIdaLicense(path, home);
		} catch (error) {
			reason = (error as Error).message;
		}
		expect(reason, path).not.toBe("");
		expect(reason).not.toContain(secret);
	}
	expect(idaSettings(home).licensePath).toBeUndefined();
});

test("understands a path that is typed or dropped into the terminal", () => {
	expect(typedPath(" ~/Downloads/a.hexlic ", "/h")).toBe("/h/Downloads/a.hexlic");
	expect(typedPath("/a/my\\ file.hexlic", "/h")).toBe("/a/my file.hexlic");
	expect(typedPath("'/a/my file.hexlic'", "/h")).toBe("/a/my file.hexlic");
	expect(typedPath("@~/Downloads/a.hexlic", "/h")).toBe("/h/Downloads/a.hexlic");
	expect(typedPath('@"~/my file.hexlic"', "/h")).toBe("/h/my file.hexlic");
});

test("suggests folders and license files for a path that is being typed", () => {
	put("idapro.hexlic", LICENSE);
	put("holiday.png", "x");
	mkdirSync(join(home, "Downloads", "ida old"));
	mkdirSync(join(home, ".secret"));
	expect(completeLicensePath("~", home)).toEqual(["~/Downloads/"]);
	expect(completeLicensePath("~/down", home)).toEqual(["~/Downloads/"]);
	expect(completeLicensePath("~/Downloads/i", home)).toEqual(["~/Downloads/idapro.hexlic", "~/Downloads/ida old/"]);
	expect(completeLicensePath(`${home}/Downloads/idap`, home)).toEqual([`${home}/Downloads/idapro.hexlic`]);
	expect(completeLicensePath("~/nowhere/x", home)).toEqual([]);
	expect(completeLicensePath("relative/x", home)).toEqual([]);
});
