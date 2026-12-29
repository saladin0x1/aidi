import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { CaseEvidence, CaseHome, readCase, updateCase } from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		execFileSync("/usr/bin/chflags", ["-R", "nouchg", dir]);
		rmSync(dir, { recursive: true, force: true });
	}
});

function lab() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-case-")));
	dirs.push(root);
	const folder = join(root, "intake");
	mkdirSync(folder);
	return { root, folder, home: new CaseHome(join(root, "home")) };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const TOOL = { name: "aidi-register", version: "0.1.0" };
const AGENT = { actor: "agent", tool: TOOL } as const;

/** Everything about a folder that a careless tool could change. */
function fingerprint(folder: string): string[] {
	return (readdirSync(folder, { recursive: true }) as string[]).sort().map((name) => {
		const { ino, size, mtimeNs, ctimeNs, mode } = lstatSync(join(folder, name), { bigint: true });
		return [name, ino, size, mtimeNs, ctimeNs, mode].join(" ");
	});
}

describe("the case of a folder", () => {
	test("is created outside the folder, once, and found again", () => {
		const { root, folder, home } = lab();
		expect(home.locate(folder).kind).toBe("none");
		expect(existsSync(join(root, "home"))).toBe(false);

		const caseDir = home.create(folder);
		expect(caseDir).toMatch(/\/home\/cases\/intake-[0-9a-f]{12}$/);
		expect(readdirSync(folder)).toEqual([]);
		expect(statSync(caseDir).mode & 0o777).toBe(0o700);
		expect(readCase(caseDir).caseRecord.name).toBe("intake");
		expect(home.locate(folder)).toEqual({ kind: "found", caseDir, folder });
		symlinkSync(folder, join(root, "alias"));
		expect(home.locate(join(root, "alias"))).toEqual({ kind: "found", caseDir, folder });
		expect(() => home.create(folder)).toThrow(/already a case/);
		expect(readdirSync(join(root, "home", "cases"))).toHaveLength(1);
	});

	test("a moved or replaced folder is never matched silently", () => {
		const { root, folder, home } = lab();
		const caseDir = home.create(folder);
		const moved = join(root, "renamed");
		renameSync(folder, moved);
		expect(home.locate(moved)).toEqual({ kind: "moved", caseDir, folder: moved, previousPath: folder });

		mkdirSync(folder);
		expect(home.locate(folder)).toEqual({ kind: "replaced", caseDir, folder });
		const second = home.create(folder);
		expect(second).toBe(`${caseDir}-2`);
		expect(home.locate(folder)).toMatchObject({ kind: "found", caseDir: second });

		home.continueWith(caseDir, moved);
		expect(home.locate(moved)).toMatchObject({ kind: "found", caseDir });
		expect(readFileSync(join(caseDir, "audit", "audit.jsonl"), "utf8")).toContain("case-folder-changed");
	});

	test("refuses folders that are too broad, the system's, or Aïdi's own", () => {
		const { home, folder } = lab();
		const caseDir = home.create(folder);
		for (const path of ["/", "/Users", homedir(), "/usr/bin", "/private/etc", caseDir]) {
			expect(home.locate(path), path).toMatchObject({ kind: "refused" });
			expect(() => home.create(path), path).toThrow();
		}
	});

	test("opens a folder with its own case.json as before", () => {
		const { folder, home } = lab();
		writeFileSync(join(folder, "case.json"), "{}");
		expect(home.locate(folder)).toEqual({ kind: "own", caseDir: folder, folder });
	});

	test("changes from several writers are all kept, and a dead owner's lock is taken over", async () => {
		const { folder, home } = lab();
		const caseDir = home.create(folder);
		writeFileSync(join(caseDir, "case.lock"), "99999999 gone");
		await Promise.all(
			Array.from({ length: 12 }, (_, i) => updateCase(caseDir, (store) => store.recordToolRun({ tool: { name: `t${i}`, version: "1" } }))),
		);
		expect(readCase(caseDir).listToolRuns()).toHaveLength(12);
		expect(existsSync(join(caseDir, "case.lock"))).toBe(false);
	});
});

describe("registering evidence on first use", () => {
	function evidence(options?: { copyLimitBytes: number }) {
		const { root, folder, home } = lab();
		const caseDir = home.create(folder);
		return { root, folder, caseDir, evidence: new CaseEvidence(caseDir, folder, options) };
	}

	test("hashes, freezes, and records a file without touching the original", async () => {
		const { folder, caseDir, evidence: files } = evidence();
		mkdirSync(join(folder, "logs"));
		writeFileSync(join(folder, "logs", "a b.txt"), "alpha\n");
		execFileSync("/usr/bin/xattr", ["-w", "com.apple.quarantine", "0081;5f;Safari;", join(folder, "logs", "a b.txt")]);
		const before = fingerprint(folder);

		const survey = await files.survey("");
		expect(survey).toMatchObject({ pendingBytes: 6, registered: 0, links: [], skipped: [] });
		expect(readdirSync(join(caseDir, "evidence"))).toEqual([]);
		const { evidence: items, failed } = await files.register(survey, AGENT);

		expect(failed).toEqual([]);
		expect(items).toHaveLength(1);
		expect(items[0]!.hashes.sha256).toBe(sha256("alpha\n"));
		expect(fingerprint(folder)).toEqual(before);
		const frozen = files.frozenPath("logs/a b.txt");
		expect(readFileSync(frozen, "utf8")).toBe("alpha\n");
		expect(statSync(frozen).mode & 0o777).toBe(0o400);
		expect(readdirSync(join(caseDir, "evidence"))).toEqual([sha256("alpha\n")]);
		const event = readCase(caseDir).listEvents()[0]!;
		expect(event.attributes).toMatchObject({ path: "logs/a b.txt", storage: "frozen", quarantine: "0081;5f;Safari;" });
		expect(readFileSync(join(caseDir, "audit", "audit.jsonl"), "utf8")).toMatch(/"actor":"agent","action":"evidence-ingest"/);

		expect(await files.survey("")).toMatchObject({ pending: [], registered: 1 });
	});

	test("a changed original becomes new evidence and the earlier copy stays", async () => {
		const { folder, caseDir, evidence: files } = evidence();
		const path = join(folder, "log.txt");
		writeFileSync(path, "one\n");
		await files.register(await files.survey("log.txt"), AGENT);
		appendFileSync(path, "two\n");
		const survey = await files.survey("log.txt");
		expect(survey.pending).toHaveLength(1);
		await files.register(survey, AGENT);
		expect(readFileSync(files.frozenPath("log.txt"), "utf8")).toBe("one\ntwo\n");
		expect(readFileSync(join(caseDir, "evidence", sha256("one\n")), "utf8")).toBe("one\n");
		expect(readCase(caseDir).listEvidence()).toHaveLength(2);

		// A file may turn into a folder and back.
		rmSync(path);
		mkdirSync(path);
		writeFileSync(join(path, "inner"), "x");
		await files.register(await files.survey(""), AGENT);
		expect(readFileSync(files.frozenPath("log.txt/inner"), "utf8")).toBe("x");
		rmSync(path, { recursive: true });
		writeFileSync(path, "file again");
		await files.register(await files.survey(""), AGENT);
		expect(readFileSync(files.frozenPath("log.txt"), "utf8")).toBe("file again");
	});

	test("reports links, special files, and unreadable files instead of following or hiding them", async () => {
		const { root, folder, caseDir, evidence: files } = evidence();
		writeFileSync(join(root, "secret"), "outside");
		symlinkSync(join(root, "secret"), join(folder, "link"));
		symlinkSync(root, join(folder, "up"));
		execFileSync("/usr/bin/mkfifo", [join(folder, "pipe")]);
		writeFileSync(join(folder, "closed"), "x");
		chmodSync(join(folder, "closed"), 0);
		const survey = await files.survey("");
		expect(survey.links).toEqual([
			{ name: "link", target: join(root, "secret") },
			{ name: "up", target: root },
		]);
		expect(survey.skipped).toEqual([{ name: "pipe", reason: "not a regular file" }]);
		const { evidence: items, failed } = await files.register(survey, AGENT);
		expect(items).toEqual([]);
		expect(failed).toEqual([{ name: "closed", reason: expect.stringContaining("EACCES") }]);
		expect(readdirSync(join(caseDir, "files"))).toEqual([]);
		expect(readdirSync(join(caseDir, "evidence"))).toEqual([]);
		expect(readCase(caseDir).listToolRuns()[0]).toMatchObject({ status: "failed", args: { links: 2, skipped: 2 } });
	});

	test("freezes a locked file, and hostile names stay inside the case", async () => {
		const { folder, evidence: files } = evidence();
		const names = ["-rf", "$(touch x)", "new\nline", ".hidden", "résumé", "..."];
		for (const name of names) writeFileSync(join(folder, name), name);
		execFileSync("/usr/bin/chflags", ["uchg", join(folder, ".hidden")]);
		const { failed } = await files.register(await files.survey(""), AGENT);
		expect(failed).toEqual([]);
		for (const name of names) expect(readFileSync(files.frozenPath(name), "utf8")).toBe(name);
		expect(files.nameOf(join(folder, "..", "other"))).toBeUndefined();
		expect(files.nameOf(join(folder, "..."))).toBe("...");
	});

	test("an abort keeps what was finished and leaves no partial copy", async () => {
		const { folder, caseDir, evidence: files } = evidence();
		for (const name of ["a", "b", "c"]) writeFileSync(join(folder, name), name);
		const stop = new AbortController();
		const registering = files.register(await files.survey(""), {
			...AGENT,
			signal: stop.signal,
			onProgress: ({ file }) => file === 2 && stop.abort(),
		});
		await expect(registering).rejects.toThrow();
		expect(readCase(caseDir).listEvidence().map(({ displayName }) => displayName)).toEqual(["a"]);
		expect(readdirSync(join(caseDir, "evidence"))).toEqual([sha256("a")]);
	});

	describe("from another volume", () => {
		function volume() {
			const setup = evidence({ copyLimitBytes: 1000 });
			const image = join(setup.root, "volume.dmg");
			const mount = join(setup.root, "volume");
			execFileSync("/usr/bin/hdiutil", ["create", "-size", "10m", "-fs", "APFS", "-volname", "aidi", image, "-quiet"]);
			execFileSync("/usr/bin/hdiutil", ["attach", image, "-mountpoint", mount, "-nobrowse", "-quiet"]);
			const caseDir = new CaseHome(join(setup.root, "home")).create(mount);
			return {
				mount,
				files: new CaseEvidence(caseDir, mount, { copyLimitBytes: 1000 }),
				detach: () => execFileSync("/usr/bin/hdiutil", ["detach", mount, "-force", "-quiet"]),
			};
		}

		test("copies small files and keeps large ones by reference, checked before use", async () => {
			const { mount, files, detach } = volume();
			try {
				writeFileSync(join(mount, "small"), "small");
				writeFileSync(join(mount, "large"), "x".repeat(2000));
				const survey = await files.survey("");
				const wanted = { ...survey, pending: survey.pending.filter(({ name }) => name === "small" || name === "large") };
				expect((await files.register(wanted, AGENT)).failed).toEqual([]);
				expect(lstatSync(files.frozenPath("small")).isFile()).toBe(true);
				expect(lstatSync(files.frozenPath("large")).isSymbolicLink()).toBe(true);
				expect((await files.survey("large")).references).toEqual([
					{ name: "large", path: join(mount, "large"), registered: true },
				]);
				expect(survey.references).toEqual([{ name: "large", path: join(mount, "large"), registered: false }]);
				await files.verifyReference("large");

				writeFileSync(join(mount, "large"), "y".repeat(2000));
				await expect(files.verifyReference("large")).rejects.toThrow(/not the file that was registered/);
			} finally {
				detach();
			}
		});
	});
});
