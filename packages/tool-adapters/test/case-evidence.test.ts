/**
 * Adversarial coverage for evidence registration (ADR 0009). The folder a case
 * is opened over is untrusted: a filename, a link, or a non-regular file in it
 * may be an attack. These tests prove registration stays on the forensic
 * invariants under those inputs -- it never follows a link, never reads outside
 * the folder, never opens a non-regular file, and fails closed when the tree is
 * swapped under it after the survey.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { CaseEvidence, CaseHome, readCase } from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		// Frozen copies carry the immutable (uchg) flag and mode 0o400; clear both before removing the tree.
		try {
			execFileSync("/usr/bin/chflags", ["-R", "nouchg", dir]);
		} catch {}
		rmSync(dir, { recursive: true, force: true });
	}
});

const tool = { name: "aidi-register", version: "1" } as const;

/** A fresh case over an intake folder, with an attacker-controlled area beside it (outside the case). */
function workspace() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-evidence-")));
	dirs.push(root);
	const folder = join(root, "intake");
	const outside = join(root, "outside");
	mkdirSync(folder, { recursive: true });
	mkdirSync(outside, { recursive: true });
	return { folder, outside };
}

function caseOver(folder: string): CaseEvidence {
	const caseDir = new CaseHome(join(folder, "..", "home")).create(folder);
	return new CaseEvidence(caseDir, folder);
}

const evidenceNames = (evidence: CaseEvidence) => readCase(evidence.caseDir).listEvidence().map((item) => item.displayName);

test("nameOf keeps paths inside the folder and rejects traversal and absolute escapes", () => {
	const { folder } = workspace();
	const evidence = caseOver(folder);
	expect(evidence.nameOf(join(evidence.folder, "sub", "f.bin"))).toBe(join("sub", "f.bin"));
	expect(evidence.nameOf(evidence.folder)).toBe("");
	expect(evidence.nameOf(join(evidence.folder, "..", "escape"))).toBeUndefined();
	expect(evidence.nameOf("/etc/passwd")).toBeUndefined();
});

test("a symlink in the folder is recorded as a link and its target is never frozen", async () => {
	const { folder, outside } = workspace();
	writeFileSync(join(folder, "real.bin"), "real bytes");
	writeFileSync(join(outside, "secret.bin"), "SECRET");
	symlinkSync(join(outside, "secret.bin"), join(folder, "link.bin"));
	const evidence = caseOver(folder);

	const survey = await evidence.survey("");
	expect(survey.links).toContainEqual({ name: "link.bin", target: join(outside, "secret.bin") });
	expect(survey.pending.map((f) => f.name)).toEqual(["real.bin"]);

	const result = await evidence.register(survey, { actor: "agent", tool });
	expect(result.evidence.map((e) => e.displayName)).toEqual(["real.bin"]);
	// The link target lives outside the case and is never read, so nothing holds its bytes.
	expect(evidenceNames(evidence)).not.toContain("secret.bin");
});

test("surveyFile refuses to follow a symlink and tells the caller to name the target", async () => {
	const { folder, outside } = workspace();
	writeFileSync(join(outside, "secret.bin"), "SECRET");
	symlinkSync(join(outside, "secret.bin"), join(folder, "link.bin"));
	const evidence = caseOver(folder);
	await expect(evidence.surveyFile(join(folder, "link.bin"))).rejects.toThrow(/links are not followed/);
});

test("a named pipe is skipped as not a regular file, never opened", async () => {
	const { folder } = workspace();
	writeFileSync(join(folder, "real.bin"), "bytes");
	execFileSync("/usr/bin/mkfifo", [join(folder, "pipe")]);
	const evidence = caseOver(folder);

	const survey = await evidence.survey("");
	expect(survey.skipped).toContainEqual({ name: "pipe", reason: "not a regular file" });
	expect(survey.pending.map((f) => f.name)).toEqual(["real.bin"]);
	await expect(evidence.surveyFile(join(folder, "pipe"))).rejects.toThrow(/not a regular file/);
});

test("register fails closed when a folder on the path becomes a link after the survey", async () => {
	const { folder, outside } = workspace();
	mkdirSync(join(folder, "sub"));
	writeFileSync(join(folder, "sub", "f.bin"), "original");
	const evidence = caseOver(folder);
	const survey = await evidence.survey("sub");
	expect(survey.pending.map((f) => f.name)).toEqual([join("sub", "f.bin")]);

	// Between the survey and the freeze, swap the surveyed subfolder for a link to attacker-controlled bytes.
	mkdirSync(join(outside, "sub"));
	writeFileSync(join(outside, "sub", "f.bin"), "ATTACKER");
	rmSync(join(folder, "sub"), { recursive: true, force: true });
	symlinkSync(join(outside, "sub"), join(folder, "sub"));

	const result = await evidence.register(survey, { actor: "agent", tool });
	expect(result.evidence).toHaveLength(0);
	expect(result.failed).toHaveLength(1);
	expect(result.failed[0]!.name).toBe(join("sub", "f.bin"));
	expect(result.failed[0]!.reason).toMatch(/became a link/);
	// The attacker's bytes were never frozen.
	expect(evidenceNames(evidence)).toHaveLength(0);
});

test("a file outside the folder is frozen as evidence but gets no place in the files tree", async () => {
	const { folder, outside } = workspace();
	writeFileSync(join(outside, "ext.bin"), "external bytes");
	const evidence = caseOver(folder);

	const survey = await evidence.surveyFile(join(outside, "ext.bin"));
	const result = await evidence.register(survey, { actor: "agent", tool });
	expect(result.evidence).toHaveLength(1);
	expect(result.evidence[0]!.displayName).toBe("ext.bin");
	// Its name is absolute, so it is not shown in files/, where tools read by name (place() returns early).
	expect(existsSync(join(evidence.caseDir, "files", "ext.bin"))).toBe(false);
});
