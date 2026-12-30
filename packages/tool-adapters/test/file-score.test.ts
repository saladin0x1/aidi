import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
	CaseEvidence,
	CaseHome,
	discoverXonsh,
	loadScoreModel,
	readCase,
	recordFileScore,
	scoreFile,
	scoreProfile,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		execFileSync("/usr/bin/chflags", ["-R", "nouchg", dir]);
		rmSync(dir, { recursive: true, force: true });
	}
});
function scratch(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "aidi-score-")));
	dirs.push(dir);
	return dir;
}

/** Facts EMBER2024 (Apache-2.0) published about one Mirai file. There is no malware in it. */
const MIRAI = fileURLToPath(new URL("./fixtures/ember2024-mirai.json", import.meta.url));
/** What XGBoost 3.5.0 itself answers for that record with the model in this package. */
const MIRAI_SCORE = 0.9983366;

const found = discoverXonsh();
const python = found.ok ? found.installation : { python: "/usr/bin/false", toolRoots: [] };

test("the model is the one its card describes, and a changed model is refused", async () => {
	expect(loadScoreModel().alarmLevel).toBeGreaterThan(0.5);
	const modelDir = scratch();
	const real = fileURLToPath(new URL("../models/elf-malware/", import.meta.url));
	copyFileSync(join(real, "card.json"), join(modelDir, "card.json"));
	writeFileSync(join(modelDir, "model.json"), "{}");
	expect(() => loadScoreModel(modelDir)).toThrow(/not the one/);
	expect(await scoreFile(python, MIRAI, { modelDir })).toMatchObject({ status: "failed" });
});

test("the sandbox lists no way to write, connect, or start a second process", () => {
	const profile = scoreProfile(1);
	expect(profile).toMatch(/^\(version 1\)\n\(deny default\)/);
	expect(profile).not.toMatch(/allow (network|file-write|process-fork|mach-lookup|signal)/);
});

describe.skipIf(!found.ok)("scoring in the sandbox (needs the Python of xonsh)", () => {
	const score = (name: string, bytes: string | Buffer) => {
		const path = join(scratch(), name);
		writeFileSync(path, bytes);
		return scoreFile(python, path);
	};

	test("gives XGBoost's own score for a record of real malware, and the reasons", async () => {
		const result = await scoreFile(python, MIRAI);
		expect(result).toMatchObject({ status: "scored", source: "ember-record", suspicious: true });
		if (result.status !== "scored") return;
		expect(result.score).toBeCloseTo(MIRAI_SCORE, 5);
		expect(result.reasons.length).toBeGreaterThan(0);
	});

	test("reads a Linux program, and gives the same score every time", async () => {
		const program = Buffer.concat([Buffer.from("\x7fELF\x02\x01\x01", "latin1"), Buffer.alloc(5000, "GET /bin/busybox\0")]);
		const first = await score("program", program);
		expect(first).toMatchObject({ status: "scored", source: "file", bytes: program.length });
		expect(await score("program", program)).toEqual(first);
	});

	test.each([
		["an empty file", ""],
		["a Windows program", "MZ\x90\0 This program cannot be run in DOS mode"],
		["a Linux program that is cut off", "\x7fELF\x02\x01"],
		["other JSON", '{"file_type":"ELF"}'],
		["deeply nested JSON", `${'{"a":'.repeat(100_000)}1`],
		["a record with a wrong shape", readFileSync(MIRAI, "utf8").replace('"histogram": [', '"histogram": [1, ')],
		["a record with an endless number", readFileSync(MIRAI, "utf8").replace(/"size": \d+/, '"size": 1e999')],
		["a record with a word for a number", readFileSync(MIRAI, "utf8").replace(/"size": \d+/, '"size": "big"')],
	])("does not guess about %s", async (_what, bytes) => {
		expect(await score("input", bytes)).toMatchObject({ status: "unsupported" });
	});

	test("does not wait for a pipe, and reports a folder and a time limit", async () => {
		const dir = scratch();
		execFileSync("/usr/bin/mkfifo", [join(dir, "pipe")]);
		expect(await scoreFile(python, join(dir, "pipe"))).toMatchObject({ status: "failed", reason: "not a regular file" });
		expect(await scoreFile(python, dir)).toMatchObject({ status: "failed", reason: "not a regular file" });
		expect(await scoreFile(python, MIRAI, { timeoutMs: 1 })).toMatchObject({ status: "timed-out" });
		expect(await scoreFile(python, MIRAI, { signal: AbortSignal.abort() })).toMatchObject({ status: "aborted" });
	});

	test("the sandbox keeps the scorer from writing, connecting, starting programs, and reading the user's files", () => {
		const dir = scratch();
		writeFileSync(join(dir, "secret"), "secret");
		symlinkSync(join(dir, "secret"), join(dir, "link"));
		const attempt = (code: string) => {
			const roots = python.toolRoots.flatMap((root, i) => ["-D", `TOOL_ROOT_${i}=${root}`]);
			const profile = ["-p", scoreProfile(python.toolRoots.length), ...roots, "-D", "RUNNER=/none", "-D", "MODEL=/none"];
			const script = `import os, socket, sys\ntry:\n  ${code}\n  print("DONE")\nexcept OSError as e: print(e.errno)`;
			return execFileSync("/usr/bin/sandbox-exec", [...profile, python.python, "-I", "-S", "-B", "-c", script, dir], {
				cwd: "/",
				encoding: "utf8",
			}).trim();
		};
		expect(attempt("open(sys.argv[1] + '/secret').read()")).toBe("1");
		expect(attempt("open(sys.argv[1] + '/link').read()")).toBe("1");
		expect(attempt("open(sys.argv[1] + '/new', 'w')")).toBe("1");
		expect(attempt("os.fork()")).toBe("1");
		expect(attempt("os.execv('/bin/ls', ['ls'])")).toBe("1");
		expect(attempt("socket.create_connection(('127.0.0.1', 9), 1)")).toBe("1");
	});

	test("records the score on the evidence, and refuses bytes that are not evidence", async () => {
		const root = scratch();
		const folder = join(root, "intake");
		mkdirSync(folder);
		copyFileSync(MIRAI, join(folder, "mirai.json"));
		const caseDir = new CaseHome(join(root, "home")).create(folder);
		const evidence = new CaseEvidence(caseDir, folder);
		await evidence.register(await evidence.survey("mirai.json"), { actor: "agent", tool: { name: "test", version: "1" } });

		const model = loadScoreModel();
		const result = await scoreFile(python, evidence.frozenPath("mirai.json"));
		await recordFileScore(caseDir, "mirai.json", result, model, Date.now());
		const store = readCase(caseDir);
		const event = store.listEvents().find(({ dataType }) => dataType === "ml:score:elf");
		expect(event).toMatchObject({ evidenceId: store.listEvidence()[0]!.id, attributes: { suspicious: true } });
		expect(store.listToolRuns().at(-1)).toMatchObject({ tool: { name: "score_file" }, status: "completed" });
		expect(store.listFindings()).toEqual([]);
		expect(readFileSync(join(caseDir, "audit", "audit.jsonl"), "utf8")).toContain('"action":"file-score"');

		const other = await score("other", "\x7fELF");
		await expect(recordFileScore(caseDir, "other", other, model, Date.now())).rejects.toThrow(/not evidence/);
	});
});
