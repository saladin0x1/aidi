import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runVmImage } from "../src/commands/vm-image.ts";

const recipesDir = fileURLToPath(new URL("../../../images", import.meta.url));
let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "aidi-vm-image-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const run = (...args: string[]) => runVmImage(args, { recipesDir, homeDir: dir, helperPath: process.execPath }, () => {});

test("the shipped Ubuntu recipe is valid and discloses its download instead of starting it", async () => {
	await expect(run("bake", "ubuntu-24.04")).rejects.toThrow(/https:\/\/cloud-images\.ubuntu\.com\/.*\n.*--allow-network/);
});

test("lists an empty store and refuses bad arguments", async () => {
	expect(await run("list")).toBe("no golden images baked yet");
	await expect(run("bake", "../ubuntu-24.04")).rejects.toThrow("unknown recipe");
	await expect(run("bake", "ubuntu-24.04", "--from")).rejects.toThrow("--from needs a path");
	await expect(run("bake", "ubuntu-24.04", "--from", "x", "--allow-network")).rejects.toThrow("cannot be combined");
	await expect(run("bake", "ubuntu-24.04", "--from", join(dir, "missing"))).rejects.toThrow("ENOENT");
	await expect(run("remove")).rejects.toThrow("usage:");
});
