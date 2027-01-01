import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readScanProfile, type SandboxedCommand, sandboxedReadScan } from "../src/read-scan-sandbox.ts";

function run(cmd: SandboxedCommand): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child = spawn(cmd.command, [...cmd.args], { stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (c: Buffer) => {
			stdout += c.toString();
		});
		child.stderr.on("data", (c: Buffer) => {
			stderr += c.toString();
		});
		child.on("close", (code) => resolve({ code, stdout, stderr }));
		child.on("error", () => resolve({ code: -1, stdout, stderr }));
	});
}

describe("read-scan sandbox (B28)", () => {
	it("refuses the network and writing by construction", () => {
		const profile = readScanProfile();
		expect(profile).toContain("(deny default)");
		// Nothing grants the network or writing, so (deny default) keeps both off.
		expect(profile).not.toMatch(/allow\s+network/);
		expect(profile).not.toMatch(/allow\s+file-write/);
		// Paths enter as parameters, never interpolated into the profile text.
		expect(profile).toContain('(param "ROOT")');
		expect(profile).toContain('(param "BIN")');
	});

	it.skipIf(process.platform !== "darwin")("reads inside the folder but not outside it", async () => {
		const root = mkdtempSync(join(tmpdir(), "scan-root-"));
		const other = mkdtempSync(join(tmpdir(), "scan-other-"));
		try {
			const inside = join(root, "inside.txt");
			const outside = join(other, "secret.txt");
			writeFileSync(inside, "inside-ok");
			writeFileSync(outside, "TOP-SECRET");

			// A file under the search root is readable.
			const allowed = await run(sandboxedReadScan("/bin/cat", [inside], root));
			expect(allowed.code).toBe(0);
			expect(allowed.stdout).toContain("inside-ok");

			// A file outside the search root is refused, so its contents never appear.
			const blocked = await run(sandboxedReadScan("/bin/cat", [outside], root));
			expect(blocked.code).not.toBe(0);
			expect(blocked.stdout).not.toContain("TOP-SECRET");
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(other, { recursive: true, force: true });
		}
	});

	it.skipIf(process.platform === "darwin")("passes the command through off macOS", () => {
		const cmd = sandboxedReadScan("/bin/echo", ["hi"], tmpdir());
		expect(cmd.command).toBe("/bin/echo");
		expect(cmd.args).toEqual(["hi"]);
	});
});
