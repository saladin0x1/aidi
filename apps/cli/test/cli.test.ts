import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runFindingAdd, runFindingReview } from "../src/commands/finding.ts";
import { runInit } from "../src/commands/init.ts";
import { runIngest } from "../src/commands/ingest.ts";
import { runList } from "../src/commands/list.ts";
import { runReport } from "../src/commands/report.ts";
import { runStatus } from "../src/commands/status.ts";
import { CliError } from "../src/cli-error.ts";
import { loadCase } from "../src/persist.ts";
import { CLI_VERSION } from "../src/version.ts";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
	const dir = mkdtempSync(join(tmpdir(), "aidi-cli-"));
	tempDirs.push(dir);
	return dir;
}

/** Creates a case in a fresh temp directory and returns its path. */
async function makeCase(name: string): Promise<string> {
	const root = scratch();
	const caseDir = join(root, name);
	runInit({ caseDir, name });
	return caseDir;
}

/** Creates a content file in a fresh temp directory and returns its path. */
function makeFile(content: string): string {
	const file = join(scratch(), "note.txt");
	writeFileSync(file, content);
	return file;
}

describe("aidi case commands", () => {
	test("version stays in sync with package.json", () => {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
			version: string;
		};
		expect(CLI_VERSION).toBe(pkg.version);
	});

	test("init creates the workspace layout and a loadable case", () => {
		const root = scratch();
		const caseDir = join(root, "demo");
		runInit({ caseDir, name: "demo" });
		for (const dir of ["evidence", "derived", "audit", "indexes", "reports", "working"]) {
			expect(existsSync(join(caseDir, dir))).toBe(true);
		}
		expect(loadCase(caseDir).caseRecord.name).toBe("demo");
	});

	test("init refuses to overwrite an existing case", () => {
		const root = scratch();
		const caseDir = join(root, "demo");
		runInit({ caseDir, name: "demo" });
		expect(() => runInit({ caseDir, name: "again" })).toThrow(/already exists/);
	});

	test("ingest hashes the file and records evidence, tool run, and event", async () => {
		const caseDir = await makeCase("demo");
		const content = "hello aidi playground\n";
		const file = makeFile(content);

		await runIngest({ caseDir, files: [file] });

		const store = loadCase(caseDir);
		const evidence = store.listEvidence();
		expect(evidence).toHaveLength(1);
		expect(evidence[0]!.displayName).toBe("note.txt");
		expect(evidence[0]!.hashes.sha256).toBe(createHash("sha256").update(content).digest("hex"));
		expect(evidence[0]!.sizeBytes).toBe(Buffer.byteLength(content));
		expect(evidence[0]!.source.path).toBe(file);
		expect(store.listToolRuns()).toHaveLength(1);
		expect(store.listToolRuns()[0]!.tool.name).toBe("aidi-case");
		expect(store.listEvents()).toHaveLength(1);
		expect(store.listEvents()[0]!.dataType).toBe("fs:file:ingested");
	});

	test("ingest fails closed on a missing file", async () => {
		const caseDir = await makeCase("demo");
		await expect(
			runIngest({ caseDir, files: [join(scratch(), "missing.bin")] }),
		).rejects.toThrow(/no such file/);
	});

	test("claimed findings cannot be confirmed directly; recorded ones can", async () => {
		const caseDir = await makeCase("demo");
		await runIngest({ caseDir, files: [makeFile("x")] });
		const store = loadCase(caseDir);
		const event = store.listEvents()[0]!;

		const claimed = store.addFinding({ claim: "no support yet", confidence: "low" });
		expect(claimed.state).toBe("claimed");
		expect(() => store.setFindingState(claimed.id, "confirmed")).toThrow(/Illegal finding state transition/);

		const recorded = store.addFinding({
			claim: "supported claim",
			confidence: "medium",
			supports: [event.id],
		});
		expect(recorded.state).toBe("recorded");
		expect(store.setFindingState(recorded.id, "confirmed").state).toBe("confirmed");
	});

	test("finding add and review through the commands", async () => {
		const caseDir = await makeCase("demo");
		await runIngest({ caseDir, files: [makeFile("evidence body")] });
		const eventId = loadCase(caseDir).listEvents()[0]!.id;

		runFindingAdd({
			caseDir,
			claim: "claim with support",
			confidence: "high",
			supports: [eventId],
			limitations: [],
		});
		const finding = loadCase(caseDir).listFindings()[0]!;
		expect(finding.state).toBe("recorded");

		runFindingReview({ caseDir, findingId: finding.id, state: "confirmed" });
		expect(loadCase(caseDir).listFindings()[0]!.state).toBe("confirmed");
	});

	test("list, status, and report run on a populated case; the report is deterministic", async () => {
		const caseDir = await makeCase("demo");
		await runIngest({ caseDir, files: [makeFile("deterministic")] });
		const eventId = loadCase(caseDir).listEvents()[0]!.id;
		runFindingAdd({ caseDir, claim: "c", confidence: "low", supports: [eventId], limitations: [] });

		runList({ caseDir });
		runStatus({ caseDir });
		runReport({ caseDir });
		runReport({ caseDir });

		const reportPath = join(caseDir, "reports", "case-summary.md");
		const first = readFileSync(reportPath, "utf8");
		runReport({ caseDir });
		expect(readFileSync(reportPath, "utf8")).toBe(first);
		expect(first).toContain("note.txt");
		expect(first).not.toMatch(/generated at/i);
	});

	test("commands fail closed outside a case", () => {
		const notACase = scratch();
		expect(() => runList({ caseDir: notACase })).toThrow(/not an Aïdi case/);
		expect(() => runStatus({ caseDir: notACase })).toThrow(CliError);
	});
});
