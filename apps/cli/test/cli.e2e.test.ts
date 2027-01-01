/**
 * End-to-end tests: the real `aidi` binary, real filesystem, real hashing.
 *
 * Unlike cli.test.ts (which calls command functions in-process), these tests
 * spawn `node dist/cli.js` — the exact artifact ~/.local/bin/aidi execs — and
 * verify what actually landed on disk: case.json, audit/audit.jsonl, and
 * reports/case-summary.md. Evidence hashes are cross-checked with the
 * operating system's own `shasum` implementation, not Node crypto, so a hash
 * bug would have to exist in both to pass.
 *
 * Requires `npm run build` first; skipped with an explicit reason otherwise.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

if (!existsSync(CLI)) {
	console.warn(
		"[e2e] skipping: apps/cli is not built. Run `npm run build` (or `npm run build --workspace @aidi/cli`) so dist/cli.js exists.",
	);
}

const e2e = existsSync(CLI) ? describe : describe.skip;

/** Deterministic PRNG so the binary fixture is byte-stable across runs. */
function mulberry32(seed: number): () => number {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const tempDirs: string[] = [];
/** Cases are kept under the home folder; each test gets its own. */
let home: string;

beforeEach(() => {
	home = scratch();
});
afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "aidi-e2e-")));
	tempDirs.push(dir);
	return dir;
}

interface Run {
	status: number;
	stdout: string;
	stderr: string;
}

/** Runs the real built binary, exactly as the aidi launcher does. */
function aidi(args: readonly string[], cwd: string): Run {
	const result = spawnSync(process.execPath, [CLI, ...args], {
		cwd,
		encoding: "utf8",
		env: { ...process.env, HOME: home },
	});
	return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Independent SHA-256 via the OS's shasum, not Node's crypto. */
function externalSha256(file: string): string {
	const output = execFileSync("shasum", ["-a", "256", file], { encoding: "utf8" });
	return output.trim().split(/\s+/)[0]!;
}

interface CaseJson {
	readonly schemaVersion: number;
	readonly case: { readonly id: string; readonly name: string };
	readonly evidence: ReadonlyArray<{
		readonly id: string;
		readonly displayName: string;
		readonly hashes: { readonly sha256: string };
		readonly sizeBytes?: number;
		readonly source: { readonly path: string };
	}>;
	readonly toolRuns: ReadonlyArray<{ readonly id: string; readonly status: string }>;
	readonly events: ReadonlyArray<{ readonly id: string; readonly dataType: string }>;
	readonly findings: ReadonlyArray<{ readonly id: string; readonly state: string }>;
}

function readCaseJson(caseDir: string): CaseJson {
	return JSON.parse(readFileSync(join(caseDir, "case.json"), "utf8")) as CaseJson;
}

function auditLines(caseDir: string): ReadonlyArray<Record<string, unknown>> {
	return readFileSync(join(caseDir, "audit", "audit.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The records of the only case under the test's home. */
function onlyCase(): string {
	const cases = join(home, ".aidi", "cases");
	const names = readdirSync(cases);
	expect(names).toHaveLength(1);
	return join(cases, names[0]!);
}

/** A folder that is a case, with the given files from another folder already ingested. */
async function caseWithFiles(
	files: ReadonlyArray<{ name: string; bytes: Buffer }>,
): Promise<{ folder: string; sourceDir: string; caseDir: string }> {
	const root = scratch();
	const folder = join(root, "case");
	const sourceDir = join(root, "source");
	mkdirSync(sourceDir, { recursive: true });
	mkdirSync(folder, { recursive: true });
	for (const file of files) writeFileSync(join(sourceDir, file.name), file.bytes);

	const init = aidi(["case", "init", ".", "--name", "e2e-demo", "--description", "end-to-end check"], folder);
	expect(init.status).toBe(0);

	// Exercise both relative (cwd-resolved) and absolute evidence paths.
	const relative = files.slice(0, 1).map((file) => `../source/${file.name}`);
	const absolute = files.slice(1).map((file) => join(sourceDir, file.name));
	const ingest = aidi(["case", "ingest", ...relative, ...absolute], folder);
	expect(ingest.stderr).toBe("");
	expect(ingest.status).toBe(0);
	expect(readdirSync(folder)).toEqual([]);
	return { folder, sourceDir, caseDir: onlyCase() };
}

const NOTE = Buffer.from("aidi e2e playground note\n", "utf8");
const BLOB = (() => {
	const random = mulberry32(0xa1d1);
	const bytes = Buffer.alloc(64 * 1024);
	for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
	return bytes;
})();
const HOSTILE_NAME = "résumé (v2) – final.txt";

e2e("e2e: aidi case lifecycle (spawned binary)", () => {
	test("init -> ingest -> finding -> review -> report, verified from persisted bytes", async () => {
		const { folder, sourceDir, caseDir } = await caseWithFiles([
			{ name: "note.txt", bytes: NOTE },
			{ name: "blob.bin", bytes: BLOB },
			{ name: HOSTILE_NAME, bytes: NOTE },
		]);

		// Workspace layout on disk.
		for (const dir of ["evidence", "files", "derived", "audit", "indexes", "reports", "working"]) {
			expect(existsSync(join(caseDir, dir))).toBe(true);
		}

		// case.json is a versioned, loadable snapshot of all three items.
		const snapshot = readCaseJson(caseDir);
		expect(snapshot.schemaVersion).toBe(1);
		expect(snapshot.case.name).toBe("e2e-demo");
		expect(snapshot.evidence).toHaveLength(3);
		expect(snapshot.evidence.map((item) => item.displayName)).toContain(HOSTILE_NAME);
		expect(snapshot.toolRuns).toHaveLength(3);
		expect(snapshot.toolRuns.every((run) => run.status === "completed")).toBe(true);
		expect(snapshot.events.every((event) => event.dataType === "fs:file:ingested")).toBe(true);

		// Every registered hash matches the OS's independent shasum of both the
		// original and the frozen copy.
		for (const item of snapshot.evidence) {
			const source = join(sourceDir, item.displayName);
			expect(item.hashes.sha256).toBe(externalSha256(source));
			expect(item.sizeBytes).toBe(statSync(source).size);
			expect(item.source.path).toBe(source);
			expect(externalSha256(join(caseDir, "evidence", item.hashes.sha256))).toBe(item.hashes.sha256);
		}

		// The audit ledger holds one append-only JSON line per material action.
		const ledger = auditLines(caseDir);
		expect(ledger).toHaveLength(4);
		expect(ledger[0]!.action).toBe("case-init");
		for (const entry of ledger.slice(1)) {
			expect(entry.action).toBe("evidence-ingest");
			expect(entry.actor).toBe("user");
			expect(entry.caseId).toBe(snapshot.case.id);
			expect(snapshot.evidence.some((item) => item.id === entry.subject)).toBe(true);
		}

		// Human review gate: a supported finding can be confirmed; the
		// transition is visible in both stdout and the persisted snapshot.
		const eventId = snapshot.events[0]!.id;
		const add = aidi(
			[
				"case",
				"finding",
				"add",
				"--claim",
				"the note was ingested and hashed",
				"--confidence",
				"high",
				"--supports",
				eventId,
			],
			folder,
		);
		expect(add.status).toBe(0);
		const findingId = add.stdout.match(/^Finding (\S+):/m)?.[1];
		expect(findingId).toMatch(/^finding_/);
		expect(readCaseJson(caseDir).findings[0]!.state).toBe("recorded");

		const review = aidi(["case", "finding", "review", findingId!, "--state", "confirmed"], folder);
		expect(review.status).toBe(0);
		expect(review.stdout).toContain("recorded -> confirmed");
		expect(readCaseJson(caseDir).findings[0]!.state).toBe("confirmed");

		// The report is a pure function of the snapshot: same bytes every run.
		const report = aidi(["case", "report"], folder);
		expect(report.status).toBe(0);
		const reportPath = join(caseDir, "reports", "case-summary.md");
		const first = readFileSync(reportPath, "utf8");
		const secondRun = aidi(["case", "report"], folder);
		expect(secondRun.status).toBe(0);
		expect(readFileSync(reportPath, "utf8")).toBe(first);
		expect(first).toContain("# Case report — e2e-demo");
		expect(first).toContain("confirmed");
		for (const item of snapshot.evidence) expect(first).toContain(item.hashes.sha256);

		// Status renders the confirmed finding without touching the case file.
		const status = aidi(["case", "status"], folder);
		expect(status.status).toBe(0);
		expect(status.stdout).toContain("confirmed");
		expect(status.stdout).toContain("fs:file:ingested x3");

		// Material actions appended: init + 3 ingest + finding-add + finding-review + 2 report.
		expect(auditLines(caseDir).map((entry) => entry.action)).toEqual([
			"case-init",
			"evidence-ingest",
			"evidence-ingest",
			"evidence-ingest",
			"finding-add",
			"finding-review",
			"report-generate",
			"report-generate",
		]);
	});

	test("fail-closed: every failure mode exits non-zero with a message on stderr", async () => {
		const { folder } = await caseWithFiles([{ name: "note.txt", bytes: NOTE }]);

		const missing = aidi(["case", "ingest", "does-not-exist.bin"], folder);
		expect(missing.status).toBe(1);
		// The error names the resolved absolute path, which is the precise truth.
		expect(missing.stderr).toContain("no such file:");
		expect(missing.stderr).toContain("does-not-exist.bin");

		const notCase = aidi(["case", "list"], scratch());
		expect(notCase.status).toBe(1);
		expect(notCase.stderr).toContain("not an Aïdi case");

		const reinit = aidi(["case", "init", ".", "--name", "again"], folder);
		expect(reinit.status).toBe(1);
		expect(reinit.stderr).toContain("already a case");

		// A claim without recorded evidence cannot be confirmed: the human
		// review gate is enforced by the store, not just the docs.
		const claim = aidi(["case", "finding", "add", "--claim", "unsupported claim"], folder);
		expect(claim.status).toBe(0);
		const claimId = claim.stdout.match(/^Finding (\S+):/m)?.[1]!;
		const premature = aidi(["case", "finding", "review", claimId, "--state", "confirmed"], folder);
		expect(premature.status).toBe(1);
		expect(premature.stderr).toContain("Illegal finding state transition");
	});

	test("adversarial: a link is refused, not followed", async () => {
		const root = scratch();
		const folder = join(root, "case");
		const target = join(root, "target.bin");
		mkdirSync(folder);
		writeFileSync(target, NOTE);
		symlinkSync(target, join(folder, "link.bin"));

		expect(aidi(["case", "init"], folder).status).toBe(0);
		const ingest = aidi(["case", "ingest", "link.bin"], folder);
		expect(ingest.status).toBe(1);
		expect(ingest.stderr).toContain("links are not followed");
		expect(readCaseJson(onlyCase()).evidence).toEqual([]);
	});

	test("refuses to make a case of the home folder", () => {
		const init = aidi(["case", "init"], home);
		expect(init.status).toBe(1);
		expect(init.stderr).toContain("too broad");
		expect(existsSync(join(home, ".aidi"))).toBe(false);
	});
});
