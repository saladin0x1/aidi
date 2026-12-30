import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { CaseHome, readCase, readRunOutputs, saveRunOutput, updateCase } from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function newCase(): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-runs-")));
	dirs.push(root);
	mkdirSync(join(root, "intake"));
	return new CaseHome(join(root, "home")).create(join(root, "intake"));
}

const call = (name: string) => ({
	tool: { name, version: "1" },
	args: { path: "program" },
	status: "completed" as const,
	startedAt: 1_767_000_000_000,
});

test("an answer is saved once, read-only, and found by its label", async () => {
	const caseDir = newCase();
	expect((await saveRunOutput(caseDir, call("read"), "entry 0x401000\n")).label).toBe("R1");
	expect((await saveRunOutput(caseDir, call("xonsh"), "é\u0000")).label).toBe("R2");

	const file = join(caseDir, "runs", "R1.txt");
	expect(readFileSync(file, "utf8")).toBe("entry 0x401000\n");
	expect(statSync(file).mode & 0o777).toBe(0o400);
	const saved = readRunOutputs(caseDir);
	expect([...saved.keys()]).toEqual(["R1", "R2"]);
	expect(saved.get("R1")?.run).toMatchObject({ tool: { name: "read" }, args: { path: "program" }, status: "completed" });
	expect(saved.get("R2")?.text).toBe("é\u0000");
	expect([...readRunOutputs(caseDir, new Set(["R2"])).keys()]).toEqual(["R2"]);
});

test("a run that its adapter recorded gets the answer instead of a second run", async () => {
	const caseDir = newCase();
	const id = await updateCase(caseDir, (store) => store.recordToolRun({ tool: { name: "score_file", version: "1" } }).id);
	expect((await saveRunOutput(caseDir, id, "score 0.3548")).label).toBe("R1");
	expect(readCase(caseDir).listToolRuns()).toHaveLength(1);
	await expect(saveRunOutput(caseDir, id, "score 0.9999")).rejects.toThrow(/already has an output/);
	expect(readRunOutputs(caseDir).get("R1")?.text).toBe("score 0.3548");
});

test("answers saved at the same time get different labels", async () => {
	const caseDir = newCase();
	const labels = await Promise.all(["a", "b", "c", "d"].map(async (text) => (await saveRunOutput(caseDir, call("read"), text)).label));
	expect([...labels].sort()).toEqual(["R1", "R2", "R3", "R4"]);
});

test("an answer that changed or is gone is refused", async () => {
	const caseDir = newCase();
	await saveRunOutput(caseDir, call("read"), "190 bytes");
	const file = join(caseDir, "runs", "R1.txt");
	chmodSync(file, 0o600);
	writeFileSync(file, "191 bytes");
	expect(() => readRunOutputs(caseDir)).toThrow(/R1 has changed/);
	rmSync(file);
	expect(() => readRunOutputs(caseDir)).toThrow(/R1 is missing/);
});
