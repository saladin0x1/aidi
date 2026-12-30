import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CaseHome, readCase, updateCase } from "@aidi/tool-adapters";
import { afterEach, expect, test, vi } from "vitest";
import { CaseFolders } from "../src/extensions/aidi/case-folders.ts";
import permissionGate from "../src/extensions/aidi/permission-gate.ts";
import { RunRecords } from "../src/extensions/aidi/run-records.ts";
import { fakeExtensionApi } from "./aidi-fake-extension-api.ts";

type Handler = (event: object, ctx: object) => Promise<any>;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		execFileSync("/usr/bin/chflags", ["-R", "nouchg", dir]);
		rmSync(dir, { recursive: true, force: true });
	}
	delete process.env.AIDI_CODING_AGENT_DIR;
});

function setup(options: { runs?: RunRecords; isCase?: boolean } = {}) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-run-records-")));
	dirs.push(root);
	process.env.AIDI_CODING_AGENT_DIR = join(root, "agent");
	const folder = join(root, "intake");
	mkdirSync(folder);
	writeFileSync(join(folder, "notes.txt"), "entry 0x401000");
	const home = new CaseHome(join(root, "home"));
	const caseDir = options.isCase === false ? undefined : home.create(folder);
	const fake = fakeExtensionApi();
	permissionGate(fake.api, {
		cases: new CaseFolders({ home }),
		...(options.runs ? { runs: options.runs } : {}),
	});
	const ctx = {
		ui: { select: vi.fn(async () => undefined), input: vi.fn(), notify: vi.fn() },
		cwd: folder,
		hasUI: options.isCase !== false,
	};
	/** One call through the gate and back, as the engine makes it. */
	const call = async (toolName: string, input: object, text: string, rest: object = {}) => {
		const event = { toolName, toolCallId: Math.random().toString(36), input };
		const blocked = await (fake.handlers.get("tool_call") as Handler)(event, ctx);
		if (blocked?.block) return { blocked };
		const answer = { ...event, content: [{ type: "text", text }], isError: false, ...rest };
		const changed = await (fake.handlers.get("tool_result") as Handler)(answer, ctx);
		return { note: changed?.content.at(-1).text as string | undefined };
	};
	return { caseDir, call };
}

test("an answer is saved with what the agent asked for, and the agent sees its label", async () => {
	const { caseDir, call } = setup();
	const first = await call("read", { path: "notes.txt" }, "entry 0x401000");
	expect(first.note).toBe("[Aïdi: Registered 1 file as evidence. Saved as R1.]");
	expect((await call("grep", { pattern: "entry" }, "notes.txt:1")).note).toBe("[Aïdi: Saved as R2.]");

	expect(readFileSync(join(caseDir!, "runs", "R1.txt"), "utf8")).toBe("entry 0x401000");
	const run = readCase(caseDir!)
		.listToolRuns()
		.find(({ output }) => output?.label === "R1");
	expect(run).toMatchObject({ tool: { name: "read" }, args: { path: "notes.txt" }, status: "completed" });
});

test("failed, cut, and stopped answers keep their state", async () => {
	const { caseDir, call } = setup();
	await call("ls", {}, "no such folder", { isError: true });
	await call("grep", { pattern: "x" }, "part", { details: { truncation: { truncated: true } } });
	await call("find", { pattern: "x" }, "half", { details: { status: "aborted" }, isError: true });
	const states = readCase(caseDir!)
		.listToolRuns()
		.flatMap(({ output, status }) => (output ? [status] : []));
	expect(states).toEqual(["failed", "truncated", "aborted"]);
});

test("the run of a tool that records itself is not recorded twice", async () => {
	const { caseDir, call } = setup();
	const toolRun = await updateCase(
		caseDir!,
		(store) => store.recordToolRun({ tool: { name: "vm_log", version: "9" } }).id,
	);
	expect((await call("vm_log", { vm: "vm-1" }, "login:", { details: { toolRun } })).note).toContain("R1");
	expect(readCase(caseDir!).getToolRun(toolRun)?.output?.label).toBe("R1");
	expect(readCase(caseDir!).listToolRuns()).toHaveLength(1);
});

test("refused calls, started tasks, other tools, and folders that are no case save nothing", async () => {
	const { caseDir, call } = setup();
	expect((await call("read", { path: "/etc/passwd" }, "root")).blocked).toBeDefined();
	expect((await call("vm_list", {}, "none")).note).toBeUndefined();
	expect((await call("vm_log", { vm: "1" }, "Started", { details: { status: "started" } })).note).toBeUndefined();
	expect(existsSync(join(caseDir!, "runs"))).toBe(false);

	const closed = setup({ isCase: false });
	expect((await closed.call("ls", {}, "notes.txt")).note).toBeUndefined();
});

test("an answer that cannot be saved still reaches the agent, which learns that it cannot cite it", async () => {
	const runs = new RunRecords(async () => {
		throw new Error("disk full");
	});
	const { call } = setup({ runs });
	expect((await call("ls", {}, "notes.txt")).note).toMatch(/not saved, so nothing can cite it: disk full/);
});

test("a run names the version of the program that answered, not Aïdi's", async () => {
	const saved: unknown[] = [];
	const runs = new RunRecords(async (_caseDir, call) => {
		saved.push(call);
		return { label: "R1", sha256: "", bytes: 0 };
	});
	runs.begin("1", "xonsh", { command: "ls" }, "0.25.0");
	await runs.finish({ toolCallId: "1", content: [{ type: "text", text: "a" }], isError: false }, "/case");
	expect(saved).toMatchObject([{ tool: { name: "xonsh", version: "0.25.0" } }]);
});
