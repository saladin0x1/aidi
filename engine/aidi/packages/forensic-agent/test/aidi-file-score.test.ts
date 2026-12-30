import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolRunId } from "@aidi/core";
import { CaseHome, type FileScore, loadScoreModel } from "@aidi/tool-adapters";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CaseFolders } from "../src/extensions/aidi/case-folders.ts";
import { describeScore, FileScores, type ScorePort } from "../src/extensions/aidi/file-score-tool.ts";
import permissionGate from "../src/extensions/aidi/permission-gate.ts";
import type { VmToolDefinition } from "../src/extensions/aidi/vm-tools.ts";
import { fakeExtensionApi } from "./aidi-fake-extension-api.ts";

type Event = { toolName: string; toolCallId?: string; input: Record<string, unknown> };
type Handler = (event: Event, ctx: object) => Promise<{ block?: boolean; reason?: string } | undefined>;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		execFileSync("/usr/bin/chflags", ["-R", "nouchg", dir]);
		rmSync(dir, { recursive: true, force: true });
	}
	delete process.env.AIDI_CODING_AGENT_DIR;
});

const SCORED: FileScore = {
	status: "scored",
	source: "file",
	score: 0.99,
	suspicious: true,
	reasons: [{ what: 'texts with "/bin/"', effect: 1.5 }],
	sha256: "a".repeat(64),
	bytes: 10,
};

function setup(result: FileScore = SCORED, policy?: object) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-score-gate-")));
	dirs.push(root);
	process.env.AIDI_CODING_AGENT_DIR = join(root, "agent");
	mkdirSync(join(root, "agent"));
	if (policy) writeFileSync(join(root, "agent", "permissions.json"), JSON.stringify(policy));
	const folder = join(root, "intake");
	mkdirSync(folder);
	writeFileSync(join(folder, "program"), "original");
	const home = new CaseHome(join(root, "home"));
	const caseDir = home.create(folder);
	const port = {
		discover: () => ({ ok: true as const, installation: { python: "/py", version: "1", toolRoots: [] } }),
		model: loadScoreModel,
		score: vi.fn(async () => result),
		record: vi.fn(async () => "tool-run_1" as ToolRunId),
	} satisfies ScorePort;
	const fake = fakeExtensionApi();
	permissionGate(fake.api, { cases: new CaseFolders({ home }), scores: new FileScores(port) });
	const ui = { select: vi.fn(async () => undefined), input: vi.fn(), notify: vi.fn() };
	const gate = (event: Event) => (fake.handlers.get("tool_call") as Handler)(event, { ui, cwd: folder });
	const tool = fake.tools.get("score_file") as VmToolDefinition;
	const run = (id: string, params: object) => tool.execute(id, params, undefined, undefined, { ui } as never);
	return { root, folder, caseDir, port, ui, gate, tool, run };
}

const call = (path: string): Event => ({ toolName: "score_file", toolCallId: "call-1", input: { path } });

describe("score_file through the permission gate", () => {
	test("is off until a tool list names it", () => {
		expect(setup().tool).toMatchObject({ defaultActive: false, parameters: { additionalProperties: false } });
	});

	test("scores the frozen copy without a question, and records it in the case", async () => {
		const { caseDir, port, ui, gate, run } = setup();
		const event = call("program");
		expect(await gate(event)).toBeUndefined();
		expect(ui.select).not.toHaveBeenCalled();
		const frozen = join(caseDir, "files", "program");
		expect(event.input.path).toBe(frozen);

		const result = await run("call-1", event.input);
		expect(port.score).toHaveBeenCalledWith(expect.anything(), frozen, {});
		expect(port.record).toHaveBeenCalledWith(caseDir, "program", SCORED, expect.anything(), expect.any(Number));
		expect(result.isError).toBe(false);
		expect(result.content[0]!.text).toMatch(/^SUSPICIOUS: score 0\.9900/);
	});

	test("refuses calls the gate did not approve, a second use, and another path", async () => {
		const { port, gate, run } = setup();
		expect((await run("never-seen", { path: "program" })).isError).toBe(true);
		const event = call("program");
		await gate(event);
		expect((await run("call-1", { path: "/etc/passwd" })).isError).toBe(true);
		expect((await run("call-1", event.input)).isError).toBe(true);
		expect(port.score).not.toHaveBeenCalled();
	});

	test("refuses folders, missing files, and files outside the case", async () => {
		const { root, folder, gate } = setup();
		writeFileSync(join(root, "outside"), "x");
		mkdirSync(join(folder, "sub"));
		for (const path of ["../outside", "/etc/passwd", "missing", "sub", ""]) {
			expect(await gate(call(path)), path).toMatchObject({ block: true });
		}
	});

	test("a deny rule wins", async () => {
		const rules = [{ tool: "score_file", pattern: "*", effect: "deny" }];
		const { gate } = setup(SCORED, { schemaVersion: 1, rules });
		expect(await gate(call("program"))).toMatchObject({ block: true });
	});

	test("reports a score that could not be recorded as an error", async () => {
		const { port, gate, run } = setup();
		port.record.mockRejectedValueOnce(new Error("the case is locked"));
		const event = call("program");
		await gate(event);
		const result = await run("call-1", event.input);
		expect(result).toMatchObject({ isError: true, content: [{ text: "Not scored: the case is locked" }] });
	});
});

test("the words never turn a score into a verdict", () => {
	const model = loadScoreModel();
	expect(describeScore("x", SCORED, model)).toContain("not proof that the file is malware");
	const low = describeScore("x", { ...SCORED, score: 0.1, suspicious: false }, model);
	expect(low).toMatch(/^Not flagged/);
	expect(low).toContain("does not mean that the file is harmless");
	const other = { status: "unsupported", reason: "not ELF", sha256: "", bytes: 1 } as const;
	expect(describeScore("x", other, model)).toContain("says nothing about whether x is harmful");
});
