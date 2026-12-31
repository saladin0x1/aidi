import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCase, InMemoryCaseStore, type ShellAnalysis, snapshotCaseStore } from "@aidi/core";
import {
	CaseHome,
	type PendingXonshRun,
	TaskSession,
	type XonshExecuteOptions,
	type XonshRunResult,
} from "@aidi/tool-adapters";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CaseFolders } from "../src/extensions/aidi/case-folders.ts";
import permissionGate from "../src/extensions/aidi/permission-gate.ts";
import { type XonshAdapterPort, XonshCalls, type xonshToolDefinition } from "../src/extensions/aidi/xonsh-tool.ts";
import { fakeExtensionApi } from "./aidi-fake-extension-api.ts";

type Tool = ReturnType<typeof xonshToolDefinition>;
type Handler = (
	event: { toolName: string; toolCallId?: string; input: Record<string, unknown> },
	ctx: {
		ui: { select: ReturnType<typeof vi.fn>; input: ReturnType<typeof vi.fn>; notify: ReturnType<typeof vi.fn> };
		cwd: string;
	},
) => Promise<{ block?: boolean; reason?: string } | undefined>;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env.AIDI_CODING_AGENT_DIR;
});

function scratch(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function literal(...commands: string[][]): ShellAnalysis {
	return {
		ok: true,
		interpreter: "xonsh",
		version: "0.25.0",
		statements: [
			{
				kind: "commands",
				operators: commands.slice(1).map(() => "and" as const),
				commands: commands.map((argv) => ({ argv: argv.map((value) => ({ kind: "literal" as const, value })) })),
				features: [],
			},
		],
	};
}

const PYTHON: ShellAnalysis = {
	ok: true,
	interpreter: "xonsh",
	version: "0.25.0",
	statements: [{ kind: "python", node: "Import", source: "import os" }],
};

function fakeRun(analysis: ShellAnalysis, result?: XonshRunResult) {
	const state = { executed: 0, cancelled: 0, options: undefined as XonshExecuteOptions | undefined };
	const run: PendingXonshRun = {
		analysis,
		execute: async (options) => {
			state.executed++;
			state.options = options;
			return result ?? { status: "exited", exitCode: 0, output: "ran\n", truncated: false };
		},
		cancel: () => {
			state.cancelled++;
		},
	};
	return { run, state };
}

function setup(run: PendingXonshRun, options: { policy?: string; inCase?: boolean } = {}) {
	const agentDir = scratch("aidi-xgate-agent-");
	if (options.policy) writeFileSync(join(agentDir, "permissions.json"), options.policy);
	process.env.AIDI_CODING_AGENT_DIR = agentDir;

	const caseDir = scratch("aidi-xgate-case-");
	if (options.inCase !== false) {
		mkdirSync(join(caseDir, "working"));
		const store = new InMemoryCaseStore(createCase({ name: "xonsh gate test" }));
		writeFileSync(join(caseDir, "case.json"), JSON.stringify(snapshotCaseStore(store)));
	}

	const started = { count: 0 };
	const adapter: XonshAdapterPort = {
		discover: () => ({ ok: true, installation: { python: "/py", version: "0.25.0", toolRoots: [] } }),
		prepareSandbox: (dir) => ({
			caseDir: dir,
			workDir: join(dir, "working"),
			startDir: dir,
			evidenceFiles: [],
			skippedEvidence: [],
		}),
		start: async () => {
			started.count++;
			return run;
		},
	};
	const fake = fakeExtensionApi();
	permissionGate(fake.api, {
		xonsh: new XonshCalls(adapter, new TaskSession()),
		cases: new CaseFolders({ home: new CaseHome(join(agentDir, "home")) }),
	});
	const handler = fake.handlers.get("tool_call") as Handler;
	const tool = fake.tools.get("xonsh") as Tool;
	return { handler, tool, caseDir, agentDir, started };
}

function ui(select?: string, input?: string) {
	return {
		select: vi.fn(
			async (
				_title: string,
				_options: readonly string[],
				_opts?: {
					description?: string;
					expandedDescription?: string;
					code?: string;
					expandedCode?: string;
					codeLanguage?: string;
				},
			) => select,
		),
		input: vi.fn(async () => input),
		notify: vi.fn(),
	};
}

const call = (command: string, toolCallId = "call-1") => ({ toolName: "xonsh", toolCallId, input: { command } });
const allowAll = JSON.stringify({ schemaVersion: 1, rules: [{ tool: "xonsh", pattern: "ls *", effect: "allow" }] });

describe("xonsh through the permission gate", () => {
	test("registers an opt-in tool with a strict schema", () => {
		const { tool } = setup(fakeRun(literal(["ls"])).run);
		expect(tool.name).toBe("xonsh");
		expect(tool.defaultActive).toBe(false);
		expect(tool.parameters.required).toEqual(["command"]);
		expect(tool.parameters.additionalProperties).toBe(false);
		expect(tool.description).toContain("NOT bash");
		expect(tool.description).toContain("No network access");
		expect(tool.description).toContain("from elftools.elf.elffile import ELFFile");
		expect(tool.description).toContain("import pefile");
	});

	test("outside a case, asks about the folder and never starts a runner when the user declines", async () => {
		const { handler, caseDir, started } = setup(fakeRun(literal(["ls"])).run, { inCase: false });
		const prompt = ui();
		const result = await handler(call("ls"), { ui: prompt, cwd: caseDir });
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toMatch(/did not make this folder a case/);
		expect(started.count).toBe(0);
		expect(prompt.select).toHaveBeenCalledTimes(1);
		expect(prompt.select.mock.calls[0]?.[0]).toMatch(/^Use this folder as a case\?/);
	});

	test("an unparseable command is refused without a prompt and its runner is cancelled", async () => {
		const { run, state } = fakeRun({ ok: false, error: "does not parse as xonsh: code: x" });
		const { handler, tool, caseDir } = setup(run);
		const prompt = ui();
		const refusal = await handler(call("ls & rm -rf x"), { ui: prompt, cwd: caseDir });
		expect(refusal).toMatchObject({ block: true });
		expect(refusal?.reason).toContain("refused: does not parse as xonsh: code: x");
		// The refusal carries the xonsh tips so the agent can fix and retry instead of repeating the mistake.
		expect(refusal?.reason).toContain("xonsh tips");
		expect(prompt.select).not.toHaveBeenCalled();
		expect(state.cancelled).toBe(1);
		const result = await tool.execute("call-1", { command: "ls & rm -rf x" }, undefined);
		expect(result.isError).toBe(true);
		expect(state.executed).toBe(0);
	});

	test("an allow rule lets a plain command through, and the tool runs exactly that run", async () => {
		const { run, state } = fakeRun(literal(["ls"]));
		const { handler, tool, caseDir } = setup(run, { policy: allowAll });
		const prompt = ui();
		expect(await handler(call("ls"), { ui: prompt, cwd: caseDir })).toBeUndefined();
		expect(prompt.select).not.toHaveBeenCalled();
		const result = await tool.execute("call-1", { command: "ls" }, undefined);
		expect(state.executed).toBe(1);
		expect(result.isError).toBe(false);
		expect(result.content[0]!.text).toBe("ran\n[exit status 0]");
	});

	test("Python code asks, shows the parse and the reason, and runs once approved", async () => {
		const { run, state } = fakeRun(PYTHON);
		const { handler, tool, caseDir } = setup(run, { policy: allowAll });
		const prompt = ui("Yes, once");
		expect(await handler(call("import os"), { ui: prompt, cwd: caseDir })).toBeUndefined();
		const [title, , opts] = prompt.select.mock.calls[0]!;
		expect(title).toBe("Aïdi permission: xonsh");
		expect(opts?.code).toContain("import os");
		expect(opts?.expandedDescription).toContain("why asking: Python code");
		await tool.execute("call-1", { command: "import os" }, undefined);
		expect(state.executed).toBe(1);
	});

	test("a chained command shows every program it runs on its own line", async () => {
		const { run } = fakeRun(literal(["ls"], ["rm", "-rf", "working"]));
		const { handler, caseDir } = setup(run, { policy: allowAll });
		const prompt = ui("No, and tell the agent why", "");
		await handler(call("ls && rm -rf working"), { ui: prompt, cwd: caseDir });
		const [title, , opts] = prompt.select.mock.calls[0]!;
		expect(title).toBe("Aïdi permission: xonsh");
		expect(opts?.code).toContain("ls && rm -rf working");
		expect(opts?.expandedDescription).toContain("runs: ls\nruns: rm -rf working");
		expect(opts?.expandedDescription).not.toContain(" ; ");
	});

	test("declining blocks the call and cancels the runner", async () => {
		const { run, state } = fakeRun(PYTHON);
		const { handler, caseDir } = setup(run);
		const result = await handler(call("import os"), {
			ui: ui("No, and tell the agent why", "not now"),
			cwd: caseDir,
		});
		expect(result).toMatchObject({ block: true, reason: "declined by user — not now" });
		expect(state.cancelled).toBe(1);
		expect(state.executed).toBe(0);
	});

	test("a deny rule on any command of a compound refuses without prompting", async () => {
		const { run, state } = fakeRun(literal(["ls"], ["rm", "-rf", "x"]));
		const policy = JSON.stringify({ schemaVersion: 1, rules: [{ tool: "xonsh", pattern: "rm *", effect: "deny" }] });
		const { handler, caseDir } = setup(run, { policy });
		const prompt = ui();
		const result = await handler(call("ls && rm -rf x"), { ui: prompt, cwd: caseDir });
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("deny xonsh rm *");
		expect(prompt.select).not.toHaveBeenCalled();
		expect(state.cancelled).toBe(1);
	});

	test("the tool refuses calls the gate never approved, and commands changed after approval", async () => {
		const { run, state } = fakeRun(literal(["ls"]));
		const { handler, tool, caseDir } = setup(run, { policy: allowAll });
		const unapproved = await tool.execute("never-seen", { command: "ls" }, undefined);
		expect(unapproved.isError).toBe(true);
		expect(unapproved.content[0]!.text).toMatch(/did not approve/);

		await handler(call("ls"), { ui: ui(), cwd: caseDir });
		const changed = await tool.execute("call-1", { command: "ls; rm -rf /" }, undefined);
		expect(changed.content[0]!.text).toMatch(/changed after it was approved/);
		expect(state.executed).toBe(0);
		expect(state.cancelled).toBe(1);
		// The approval was consumed: a retry with the original text is refused too.
		expect((await tool.execute("call-1", { command: "ls" }, undefined)).isError).toBe(true);
	});

	test("non-zero exits are errors and the timeout is clamped to the maximum", async () => {
		const { run, state } = fakeRun(literal(["ls"]), { status: "exited", exitCode: 2, output: "", truncated: false });
		const { handler, tool, caseDir } = setup(run, { policy: allowAll });
		await handler(call("ls"), { ui: ui(), cwd: caseDir });
		const result = await tool.execute("call-1", { command: "ls", timeout: 99999 }, undefined);
		expect(result.isError).toBe(true);
		expect(result.content[0]!.text).toBe("(no output)\n[exit status 2]");
		expect(state.options?.timeoutMs).toBe(600_000);
	});

	test("records xonsh decisions without persisting the command text", async () => {
		const { run } = fakeRun(literal(["ls", "secret-case-path"]));
		const policy = JSON.stringify({ schemaVersion: 1, rules: [{ tool: "xonsh", pattern: "ls *", effect: "allow" }] });
		const { handler, caseDir, agentDir } = setup(run, { policy });
		await handler(call("ls secret-case-path"), { ui: ui(), cwd: caseDir });
		const audit = readFileSync(join(agentDir, "permission-audit.jsonl"), "utf8");
		expect(audit).toContain('"tool":"xonsh"');
		expect(audit).toContain('"decision":"allow"');
		expect(audit).not.toContain("secret-case-path");
	});

	describe("background runs", () => {
		const call = (id: string, more: object = {}) => ({
			toolName: "xonsh",
			toolCallId: id,
			input: { command: "sleep 5", ...more },
		});

		test("the question says how long it keeps running, and a foreground approval does not cover it", async () => {
			const { handler, caseDir } = setup(fakeRun(literal(["sleep", "5"])).run);
			const remember = ui("Yes, for this session (exact request)");
			expect(await handler(call("1"), { ui: remember, cwd: caseDir })).toBeUndefined();
			expect(await handler(call("2"), { ui: remember, cwd: caseDir })).toBeUndefined();
			expect(remember.select).toHaveBeenCalledTimes(1);
			await handler(call("3", { background: true, timeout: 10_800 }), { ui: remember, cwd: caseDir });
			expect(remember.select).toHaveBeenCalledTimes(2);
			expect(remember.select.mock.calls[1]![2]?.description).toContain(
				"keeps running in the background for up to 3 hours",
			);
			await handler(call("4", { background: true, timeout: 10_800 }), { ui: remember, cwd: caseDir });
			expect(remember.select).toHaveBeenCalledTimes(2);
			await handler(call("5", { background: true, timeout: 86_400 }), { ui: remember, cwd: caseDir });
			expect(remember.select).toHaveBeenCalledTimes(3);
		});

		test("are refused without starting anything when nobody will be there for the end", async () => {
			const { handler, caseDir, started } = setup(fakeRun(literal(["sleep", "5"])).run);
			const print = { ui: ui(), cwd: caseDir, mode: "print" };
			const refused = await handler(call("1", { background: true }), print);
			expect(refused).toMatchObject({ block: true, reason: expect.stringContaining("interactive session") });
			expect(started.count).toBe(0);
		});
	});
});
