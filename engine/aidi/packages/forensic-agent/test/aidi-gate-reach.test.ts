import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CaseHome } from "@aidi/tool-adapters";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getDocsPath } from "../src/config.ts";
import { CaseFolders } from "../src/extensions/aidi/case-folders.ts";
import permissionGate from "../src/extensions/aidi/permission-gate.ts";
import { fakeExtensionApi } from "./aidi-fake-extension-api.ts";

type Handler = (event: object, ctx: object) => Promise<{ block?: boolean; reason?: string } | undefined>;

let root: string;
let folder: string;
beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-reach-")));
	folder = join(root, "intake");
	for (const name of ["agent", "intake", "private"]) mkdirSync(join(root, name));
	writeFileSync(join(folder, "notes.txt"), "evidence");
	writeFileSync(join(root, "private", "id_ed25519"), "secret");
	writeFileSync(join(root, "agent", "auth.json"), "{}");
	process.env.AIDI_CODING_AGENT_DIR = join(root, "agent");
});
afterEach(() => {
	delete process.env.AIDI_CODING_AGENT_DIR;
	execFileSync("/usr/bin/chflags", ["-R", "nouchg", root]);
	rmSync(root, { recursive: true, force: true });
});

function gate(answer?: string, rules: object[] = [], cwd: string = folder) {
	writeFileSync(join(root, "agent", "permissions.json"), JSON.stringify({ schemaVersion: 1, rules }));
	const home = new CaseHome(join(root, "home"));
	if (home.locate(folder).kind === "none") home.create(folder);
	const fake = fakeExtensionApi();
	permissionGate(fake.api, { cases: new CaseFolders({ home }) });
	const select = vi.fn(async (_title: string) => answer);
	const ui = { select, input: vi.fn(async () => undefined), notify: vi.fn() };
	const call = (toolName: string, path?: string) =>
		(fake.handlers.get("tool_call") as Handler)(
			{ toolName, toolCallId: "1", input: path === undefined ? {} : { path } },
			{ ui, cwd },
		);
	return { call, select };
}

const TOOLS = ["read", "grep", "find", "ls"];

test("the current folder and what is in it open without a question", async () => {
	mkdirSync(join(folder, "sub"));
	writeFileSync(join(folder, "sub", "more.txt"), "x");
	const { call, select } = gate();
	for (const path of ["notes.txt", "./notes.txt", "sub/../notes.txt", join(folder, "notes.txt"), "sub/more.txt"]) {
		expect(await call("read", path), path).toBeUndefined();
	}
	for (const tool of ["grep", "find", "ls"]) {
		for (const path of [undefined, ".", "sub", folder]) expect(await call(tool, path), tool).toBeUndefined();
	}
	expect(select).not.toHaveBeenCalled();
});

test("everything else on the Mac is refused, whatever the user answers or a rule says", async () => {
	symlinkSync(join(root, "private"), join(folder, "shortcut"));
	symlinkSync(join(root, "private", "id_ed25519"), join(folder, "innocent.txt"));
	const rules = TOOLS.map((tool) => ({ tool, pattern: "*", effect: "allow" }));
	const { call, select } = gate("Yes, once", rules);
	const paths = [
		"~",
		"~/.ssh",
		homedir(),
		"/",
		"/etc",
		"..",
		"../private",
		"notes.txt/../../private",
		join(root, "private", "id_ed25519"),
		join(root, "intake-other"),
		join(root, "agent", "auth.json"),
		join(getDocsPath(), "index.md"),
		"shortcut",
		"shortcut/id_ed25519",
		"innocent.txt",
	];
	for (const tool of TOOLS) {
		for (const path of paths) expect(await call(tool, path), `${tool} ${path}`).toMatchObject({ block: true });
	}
	expect(select).not.toHaveBeenCalled();
});

test("Aïdi started in the home folder, or above it, gives them nothing", async () => {
	for (const cwd of [homedir(), dirname(homedir()), "/"]) {
		const { call } = gate("Yes, once", [], cwd);
		for (const tool of TOOLS) {
			const result = await call(tool, ".");
			expect(result?.reason, `${tool} in ${cwd}`).toContain("holds the home folder");
		}
	}
});

test("Aïdi's API keys stay closed even in their own folder", async () => {
	const { call } = gate("Yes, once", [], join(root, "agent"));
	expect((await call("read", "auth.json"))?.reason).toContain("API keys");
	expect((await call("grep", "."))?.reason).toContain("API keys");
});
