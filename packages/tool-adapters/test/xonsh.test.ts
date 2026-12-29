import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	discoverXonsh,
	prepareSandbox,
	seatbeltArguments,
	seatbeltProfile,
	startXonshRun,
	type XonshRunResult,
} from "../src/index.ts";

const tempDirs: string[] = [];
afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A scratch lab: a case with working/, one registered evidence file outside it, one unregistered file. */
function lab() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-xonsh-")));
	tempDirs.push(root);
	const caseDir = join(root, "case");
	mkdirSync(join(caseDir, "working"), { recursive: true });
	writeFileSync(join(caseDir, "case.json"), "{}\n");
	mkdirSync(join(root, "evidence"));
	writeFileSync(join(root, "evidence", "sample.txt"), "evidence-bytes\n");
	writeFileSync(join(root, "unregistered.txt"), "SCRATCH-SECRET\n");
	return { root, caseDir, sandbox: prepareSandbox(caseDir, ["../evidence/sample.txt"]) };
}

describe("seatbelt profile (pure)", () => {
	test("is closed by default, write-scoped, and never interpolates paths", () => {
		const profile = seatbeltProfile(2, 1);
		expect(profile).toMatch(/^\(version 1\)\n\(deny default\)/);
		expect(profile).toContain('(allow file-write* (subpath (param "WORK_DIR")))');
		expect(profile).toContain('(subpath (param "TOOL_ROOT_1"))');
		expect(profile).toContain('(literal (param "EVIDENCE_0"))');
		expect(profile).not.toMatch(/network/);
		// Exec denial comes after the general allow, so it wins.
		expect(profile.indexOf("(deny process-exec")).toBeGreaterThan(profile.indexOf("(allow process-exec)"));
	});

	test("arguments pass every path as a -D parameter", () => {
		const args = seatbeltArguments(
			{ python: "/py", version: "0.25.0", toolRoots: ["/tools/a", "/tools/b"] },
			{ caseDir: "/c", workDir: "/c/working", startDir: "/c", evidenceFiles: ['/e/x "quoted").txt'], skippedEvidence: [] },
		);
		expect(args.slice(2)).toEqual([
			"-D", "TOOL_ROOT_0=/tools/a",
			"-D", "TOOL_ROOT_1=/tools/b",
			"-D", "CASE_DIR=/c",
			"-D", "WORK_DIR=/c/working",
			"-D", 'EVIDENCE_0=/e/x "quoted").txt',
		]);
		expect(args[1]).not.toContain("quoted");
	});
});

describe("prepareSandbox", () => {
	test("grants evidence files individually and reports the ones it cannot resolve", () => {
		const { root, sandbox } = lab();
		expect(sandbox.evidenceFiles).toEqual([join(root, "evidence", "sample.txt")]);
		const withMissing = prepareSandbox(join(root, "case"), ["../evidence/sample.txt", "missing.bin"]);
		expect(withMissing.skippedEvidence).toEqual(["missing.bin"]);
	});

	test("refuses the home folder as a case folder", () => {
		expect(() => prepareSandbox(homedir(), [])).toThrow(/refusing/);
	});
});

const discovery = discoverXonsh();
if (!discovery.ok) console.warn(`[xonsh] skipping sandbox integration tests: ${discovery.reason}`);
const integration = discovery.ok ? describe : describe.skip;

integration("sandboxed runner (real xonsh, real Seatbelt)", () => {
	const installation = discovery.ok ? discovery.installation : (undefined as never);
	const run = async (sandbox: ReturnType<typeof prepareSandbox>, command: string, timeoutMs = 20_000): Promise<XonshRunResult> => {
		const pending = await startXonshRun(installation, sandbox, command);
		return pending.execute({ timeoutMs, maxOutputBytes: 50 * 1024 });
	};

	test("reports structure before running anything, and cancel runs nothing", async () => {
		const { caseDir, sandbox } = lab();
		const pending = await startXonshRun(installation, sandbox, "ls && echo marker > working/marker.txt");
		expect(pending.analysis.ok).toBe(true);
		if (pending.analysis.ok) {
			const statement = pending.analysis.statements[0]!;
			expect(statement.kind).toBe("commands");
			if (statement.kind === "commands") expect(statement.commands).toHaveLength(2);
		}
		pending.cancel();
		expect(existsSync(join(caseDir, "working", "marker.txt"))).toBe(false);
	});

	test("unparseable input is reported, not run", async () => {
		const { sandbox } = lab();
		const pending = await startXonshRun(installation, sandbox, "ls & rm -rf x");
		expect(pending.analysis.ok).toBe(false);
		const result = await pending.execute({ timeoutMs: 5_000, maxOutputBytes: 1024 });
		expect(result.status).toBe("failed");
	});

	test("runs approved commands, reads the case and registered evidence", async () => {
		const { root, sandbox } = lab();
		expect(await run(sandbox, "echo hello && ls")).toMatchObject({ status: "exited", exitCode: 0, output: "hello\ncase.json\nworking\n" });
		const evidence = await run(sandbox, `cat ${join(root, "evidence", "sample.txt")}`);
		expect(evidence).toMatchObject({ status: "exited", exitCode: 0, output: "evidence-bytes\n" });
	});

	test("cannot read files outside the case and its registered evidence", async () => {
		const { root, sandbox } = lab();
		const result = await run(sandbox, `cat ${join(root, "unregistered.txt")}`);
		expect(result).toMatchObject({ status: "exited" });
		if (result.status === "exited") expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("Operation not permitted");
		expect(result.output).not.toContain("SCRATCH-SECRET");
	});

	test("writes only inside working/", async () => {
		const { root, caseDir, sandbox } = lab();
		expect(await run(sandbox, "echo ok > working/note.txt")).toMatchObject({ exitCode: 0 });
		expect(existsSync(join(caseDir, "working", "note.txt"))).toBe(true);
		const outside = await run(sandbox, `echo no > ${join(root, "escaped.txt")}`);
		expect(outside.status === "exited" && outside.exitCode !== 0).toBe(true);
		expect(existsSync(join(root, "escaped.txt"))).toBe(false);
		const caseJson = await run(sandbox, "echo no > case.json");
		expect(caseJson.status === "exited" && caseJson.exitCode !== 0).toBe(true);
	});

	test("never executes files dropped into the case", async () => {
		const { caseDir, sandbox } = lab();
		copyFileSync("/bin/echo", join(caseDir, "working", "dropped"));
		const result = await run(sandbox, "working/dropped should-not-run");
		expect(result.output).not.toContain("should-not-run");
		expect(result.status === "exited" && result.exitCode !== 0).toBe(true);
	});

	test("has no network, even to a live local listener", async () => {
		const { sandbox } = lab();
		let connections = 0;
		const server = createServer((socket) => {
			connections++;
			socket.destroy();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as { port: number }).port;
		try {
			const result = await run(sandbox, `import socket; socket.create_connection(("127.0.0.1", ${port}), timeout=3)`);
			expect(result.output).toContain("PermissionError");
			expect(connections).toBe(0);
		} finally {
			server.close();
		}
	});

	test("starts with a minimal environment: no inherited secrets, HOME is working/", async () => {
		const { sandbox } = lab();
		process.env.AIDI_TEST_FAKE_API_KEY = "sk-should-never-appear";
		try {
			const result = await run(sandbox, 'import os; print(sorted(os.environ)); print(os.environ["HOME"])');
			expect(result.output).not.toContain("AIDI_TEST_FAKE_API_KEY");
			expect(result.output).toContain(sandbox.workDir);
		} finally {
			delete process.env.AIDI_TEST_FAKE_API_KEY;
		}
	});

	test("enforces the timeout and abort, and bounds output", async () => {
		const { sandbox } = lab();
		const started = Date.now();
		expect((await run(sandbox, "sleep 30", 500)).status).toBe("timed-out");
		expect(Date.now() - started).toBeLessThan(10_000);

		const pending = await startXonshRun(installation, sandbox, "sleep 30");
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 300);
		expect((await pending.execute({ timeoutMs: 20_000, maxOutputBytes: 1024, signal: controller.signal })).status).toBe("aborted");

		const big = await startXonshRun(installation, sandbox, 'print("x" * 200000)');
		const result = await big.execute({ timeoutMs: 20_000, maxOutputBytes: 1024 });
		expect(result.truncated).toBe(true);
		expect(result.output.length).toBeLessThanOrEqual(1024);
	});

	test("a failing command reports its status and stops the rest", async () => {
		const { sandbox } = lab();
		const result = await run(sandbox, "echo before; false; echo after");
		expect(result).toMatchObject({ status: "exited", exitCode: 1 });
		expect(result.output).toContain("before");
		expect(result.output).not.toContain("after");
	});
});
