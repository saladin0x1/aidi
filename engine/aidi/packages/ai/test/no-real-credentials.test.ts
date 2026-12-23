import { globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const packages = resolve(import.meta.dirname, "../..");

describe("test suites", () => {
	// Inherited helpers once read, used, and rewrote the user's real Pi credentials.
	it("never build the path of a real Pi credential file", () => {
		const offenders = globSync("*/test/**/*.ts", { cwd: packages })
			.filter((file) => !file.endsWith("no-real-credentials.test.ts"))
			.filter((file) => /homedir\(\)[^;]*["'`/]auth\.json/.test(readFileSync(join(packages, file), "utf8")));
		expect(offenders).toEqual([]);
	});
});
