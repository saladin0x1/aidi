import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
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

function gate(answer?: string, rules: object[] = []) {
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
			{ ui, cwd: folder, model: { provider: "zai", id: "glm" } },
		);
	return { call, select };
}

const TOOLS = ["read", "grep", "find", "ls"];

test("the folder and Aïdi's documentation open without a question", async () => {
	const { call, select } = gate();
	expect(await call("read", "notes.txt")).toBeUndefined();
	for (const tool of ["grep", "find", "ls"]) expect(await call(tool), tool).toBeUndefined();
	expect(await call("read", join(getDocsPath(), "index.md"))).toBeUndefined();
	expect(select).not.toHaveBeenCalled();
});

test("anything else on the Mac asks, says who gets it, and stays closed without a yes", async () => {
	symlinkSync(join(root, "private"), join(folder, "shortcut"));
	const { call, select } = gate();
	const paths = [
		join(root, "private"),
		join(root, "private", "id_ed25519"),
		"../private",
		homedir(),
		"~",
		"/",
		"/etc",
	];
	for (const tool of TOOLS) {
		for (const path of paths) {
			select.mockClear();
			expect(await call(tool, path), `${tool} ${path}`).toMatchObject({ block: true });
			// A search above Aïdi's keys is refused at once, so it is not even asked.
			if (tool !== "grep") expect(select.mock.calls[0]?.[0], `${tool} ${path}`).toContain("sent to zai (glm)");
		}
	}
	for (const tool of ["find", "ls"]) expect(await call(tool, "shortcut"), tool).toMatchObject({ block: true });
});

test("a yes or a rule for the path opens it", async () => {
	const asked = gate("Yes, once");
	expect(await asked.call("read", join(root, "private", "id_ed25519"))).toBeUndefined();
	expect(asked.select).toHaveBeenCalledTimes(1);
	const ruled = gate(undefined, [{ tool: "read", pattern: `${root}/private/*`, effect: "allow" }]);
	expect(await ruled.call("read", join(root, "private", "id_ed25519"))).toBeUndefined();
	expect(ruled.select).not.toHaveBeenCalled();
	// The text matches the rule, the real path does not.
	writeFileSync(join(root, "other"), "x");
	expect(await ruled.call("read", `${root}/private/../other`)).toMatchObject({ block: true });
	expect(ruled.select).toHaveBeenCalledTimes(1);
	const denied = gate("Yes, once", [{ tool: "read", pattern: `${root}/other`, effect: "deny" }]);
	expect(await denied.call("read", `${root}/private/../other`)).toMatchObject({ block: true });
	expect(denied.select).not.toHaveBeenCalled();
});

test("no answer and no rule opens Aïdi's API keys", async () => {
	symlinkSync(join(root, "agent", "auth.json"), join(root, "private", "harmless.txt"));
	const { call, select } = gate("Yes, once", [{ tool: "read", pattern: "*", effect: "allow" }]);
	for (const [tool, path] of [
		["read", join(root, "agent", "auth.json")],
		["read", join(root, "private", "harmless.txt")],
		["read", join(root, "agent", "..", "agent", "auth.json")],
		["grep", join(root, "agent", "auth.json")],
		["grep", join(root, "agent")],
		["grep", root],
	] as const) {
		const result = await call(tool, path);
		expect(result?.reason, `${tool} ${path}`).toContain("API keys");
	}
	expect(select).not.toHaveBeenCalled();
});
