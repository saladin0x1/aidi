import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
	addCitedFinding,
	caseFileBytes,
	CaseEvidence,
	CaseHome,
	evidenceBytes,
	evidenceNamed,
	latestReport,
	otherEvidence,
	readCase,
	reportSlug,
	saveReport,
	saveRunOutput,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		execFileSync("/usr/bin/chflags", ["-R", "nouchg", dir]);
		rmSync(dir, { recursive: true, force: true });
	}
});

/** A case with one registered file in a subfolder and one saved answer, R1. */
async function examined() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-reports-")));
	dirs.push(root);
	const folder = join(root, "intake");
	mkdirSync(join(folder, "sub"), { recursive: true });
	writeFileSync(join(folder, "sub", "program"), "bytes");
	const caseDir = new CaseHome(join(root, "home")).create(folder);
	const evidence = new CaseEvidence(caseDir, folder);
	await evidence.register(await evidence.survey(""), { actor: "agent", tool: { name: "aidi-register", version: "1" } });
	await saveRunOutput(
		evidence.caseDir,
		{ tool: { name: "read", version: "1" }, args: {}, status: "completed", startedAt: 0 },
		"port 4444",
	);
	return { caseDir: evidence.caseDir };
}

const claim = { file: "sub/program", claim: "It uses port 4444.", confidence: "high" as const, cites: ["R1"] };

test("a finding is recorded with the answers and the file it rests on", async () => {
	const { caseDir } = await examined();
	const { label, finding } = await addCitedFinding(caseDir, { ...claim, limitations: ["Never run."] });
	expect(label).toBe("F1");
	expect(finding).toMatchObject({ state: "recorded", limitations: ["Never run."] });
	const store = readCase(caseDir);
	const event = store.getEvent(finding.supports[0]!)!;
	expect(event).toMatchObject({ dataType: "aidi:run:cited", attributes: { label: "R1" } });
	expect(store.getEvidence(event.evidenceId)?.displayName).toBe("program");
	expect(finding.toolRuns).toEqual([event.sourceToolRun]);
	expect(readFileSync(join(caseDir, "audit", "audit.jsonl"), "utf8")).toMatch(/"actor":"agent","action":"finding-add"/);
});

test("a finding without a saved answer or a known file is refused, and nothing is recorded", async () => {
	const { caseDir } = await examined();
	await expect(addCitedFinding(caseDir, { ...claim, cites: [] })).rejects.toThrow(/at least one saved answer/);
	await expect(addCitedFinding(caseDir, { ...claim, cites: ["R2"] })).rejects.toThrow(/no saved answer R2/);
	await expect(addCitedFinding(caseDir, { ...claim, file: "other" })).rejects.toThrow(/other is not evidence.*program/);
	expect(readCase(caseDir).listFindings()).toEqual([]);
});

test("a file is found by its name, its path, and the path of its frozen copy", async () => {
	const { caseDir } = await examined();
	const store = readCase(caseDir);
	for (const name of ["sub/program", "./sub/program", "program", join(caseDir, "files", "sub", "program")]) {
		const item = evidenceNamed(store, caseDir, name);
		expect(evidenceBytes(caseDir, item)?.toString(), name).toBe("bytes");
	}
});

test("reports are numbered, read-only, and one that fails leaves nothing", async () => {
	const { caseDir } = await examined();
	expect(latestReport(caseDir)).toBeUndefined();
	const write = async (folder: string) => {
		for (const name of ["a.pdf", "a-print.pdf", "report.json"]) writeFileSync(join(folder, name), name);
	};
	expect(await saveReport(caseDir, {}, write)).toBe(join(caseDir, "reports", "1"));
	expect(await saveReport(caseDir, {}, write)).toBe(join(caseDir, "reports", "2"));
	await expect(
		saveReport(caseDir, {}, async () => {
			throw new Error("no ink");
		}),
	).rejects.toThrow("no ink");
	expect(readdirSync(join(caseDir, "reports")).sort()).toEqual(["1", "2"]);
	expect(latestReport(caseDir)).toEqual({
		screen: join(caseDir, "reports", "2", "a.pdf"),
		print: join(caseDir, "reports", "2", "a-print.pdf"),
	});
	expect(() => writeFileSync(join(caseDir, "reports", "2", "a.pdf"), "x")).toThrow(/EACCES/);
	expect(existsSync(join(caseDir, "reports", "3"))).toBe(false);
});

test("a title becomes a plain file name", () => {
	expect(reportSlug("Dead on Arrival")).toBe("dead-on-arrival");
	expect(reportSlug("  Été: ../../etc/passwd  ")).toBe("ete-etc-passwd");
	expect(reportSlug("沉默")).toBe("report");
	expect(reportSlug("x".repeat(200))).toHaveLength(60);
});

test("a rule may name evidence and files the agent made, and nothing else", async () => {
	const { caseDir } = await examined();
	writeFileSync(join(caseDir, "working", "unpacked"), "inside");
	symlinkSync(join(caseDir, "case.json"), join(caseDir, "working", "link"));
	expect(caseFileBytes(caseDir, "sub/program").toString()).toBe("bytes");
	expect(caseFileBytes(caseDir, "working/unpacked").toString()).toBe("inside");
	expect(caseFileBytes(caseDir, join(caseDir, "working", "unpacked")).toString()).toBe("inside");
	for (const name of ["working/link", "working/../case.json", "working/../../../secret", "working/none", "working/", "/etc/hosts"]) {
		expect(() => caseFileBytes(caseDir, name), name).toThrow();
	}
});

test("other files are given once per content, without the examined one", async () => {
	const { caseDir } = await examined();
	const folder = join(caseDir, "..", "..", "..", "intake");
	for (const [name, text] of Object.entries({ a: "one", b: "one", c: "bytes" })) writeFileSync(join(folder, name), text);
	const evidence = new CaseEvidence(caseDir, folder);
	await evidence.register(await evidence.survey(""), { actor: "agent", tool: { name: "aidi-register", version: "1" } });
	const item = evidenceNamed(readCase(caseDir), caseDir, "sub/program");
	expect([...otherEvidence(caseDir, item)].map(({ bytes }) => bytes.toString())).toEqual(["one"]);
});
