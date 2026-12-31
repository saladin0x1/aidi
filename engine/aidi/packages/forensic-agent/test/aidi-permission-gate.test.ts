import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import permissionGate from "../src/extensions/aidi/permission-gate.ts";
import { fakeExtensionApi } from "./aidi-fake-extension-api.ts";

type ToolCallResult = { block?: boolean; reason?: string } | undefined;
interface FakeCtx {
	ui: {
		select: ReturnType<typeof vi.fn>;
		input: ReturnType<typeof vi.fn>;
		notify: ReturnType<typeof vi.fn>;
	};
}
type Handler = (event: { toolName: string; input: Record<string, unknown> }, ctx: FakeCtx) => Promise<ToolCallResult>;

const createdDirs: string[] = [];

afterEach(() => {
	for (const dir of createdDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env.AIDI_CODING_AGENT_DIR;
});

function harness(policyText?: string): { agentDir: string; handler: Handler } {
	const agentDir = mkdtempSync(join(tmpdir(), "aidi-gate-"));
	createdDirs.push(agentDir);
	if (policyText !== undefined) writeFileSync(join(agentDir, "permissions.json"), policyText);
	process.env.AIDI_CODING_AGENT_DIR = agentDir;
	const fake = fakeExtensionApi();
	permissionGate(fake.api);
	return { agentDir, handler: fake.handlers.get("tool_call") as Handler };
}

/** A UI that explodes if consulted — automatic decisions must never prompt. */
function uiThatMustNotPrompt(): FakeCtx["ui"] {
	return {
		select: vi.fn(() => {
			throw new Error("automatic decision must not open a menu");
		}),
		input: vi.fn(() => {
			throw new Error("automatic decision must not ask for a reason");
		}),
		notify: vi.fn(),
	};
}

function ctxWith(selectReturns: string | undefined, inputReturns?: string): FakeCtx {
	return {
		ui: {
			select: vi.fn(async () => selectReturns),
			input: vi.fn(async () => inputReturns),
			notify: vi.fn(),
		},
	};
}

function bash(command: string) {
	return { toolName: "bash", input: { command } };
}

function auditEntries(agentDir: string): Array<Record<string, unknown>> {
	return readFileSync(join(agentDir, "permission-audit.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("prototype command guard", () => {
	test("blocks guarded catastrophic command text without opening a menu", async () => {
		const { handler } = harness();
		const result = await handler(bash("rm -rf ~"), { ui: uiThatMustNotPrompt() });
		expect(result).toEqual({
			block: true,
			reason: "command guard refused text containing rm -rf ~",
		});
	});

	test("catches guarded text in a compound or substitution", async () => {
		const { handler } = harness();
		const compound = await handler(bash("npm test && rm -rf /"), { ui: uiThatMustNotPrompt() });
		expect(compound).toEqual({ block: true, reason: "command guard refused text containing rm -rf /" });
		const substituted = await handler(bash("echo $(rm -rf ~)"), { ui: uiThatMustNotPrompt() });
		expect(substituted).toEqual({ block: true, reason: "command guard refused text containing rm -rf ~" });
	});

	test("does not pretend lexical matching is an unbypassable floor", async () => {
		const { handler } = harness();
		const ctx = ctxWith(undefined);
		const result = await handler(bash("/bin/rm -r -f ~"), ctx);
		expect(result).toEqual({ block: true, reason: "declined by user" });
		expect(ctx.ui.select).toHaveBeenCalled();
	});
});

describe("the ask menu", () => {
	test("plain Yes allows once", async () => {
		const { handler } = harness();
		const ctx = ctxWith("Yes, once");
		const result = await handler(bash("npm test"), ctx);
		expect(result).toBeUndefined();
		expect(ctx.ui.select).toHaveBeenCalledWith(
			"Aïdi permission: bash",
			expect.anything(),
			expect.objectContaining({ description: "$ npm test" }),
		);
	});

	test("No with a reason blocks and returns the user's intent to the model", async () => {
		const { handler } = harness();
		const ctx = ctxWith("No, and tell the agent why", "use npx vitest run");
		const result = await handler(bash("npm test"), ctx);
		expect(result).toEqual({ block: true, reason: "declined by user — use npx vitest run" });
	});

	test("Esc is a refusal without a reason, never an approval", async () => {
		const { handler } = harness();
		const ctx = ctxWith(undefined);
		const result = await handler(bash("npm test"), ctx);
		expect(result).toEqual({ block: true, reason: "declined by user" });
		expect(ctx.ui.input).not.toHaveBeenCalled();
	});

	test("session approval is exact, memory-only, and does not widen to a prefix", async () => {
		const { agentDir, handler } = harness();
		const firstCtx = ctxWith("Yes, for this session (exact request)");
		expect(await handler(bash("npm test"), firstCtx)).toBeUndefined();
		expect(firstCtx.ui.notify).toHaveBeenCalledWith(
			expect.stringMatching(/^remembered exact request for this session \(approval_/),
			"info",
		);

		const exactCtx = ctxWith(undefined);
		expect(await handler(bash("npm test"), exactCtx)).toBeUndefined();
		expect(exactCtx.ui.select).not.toHaveBeenCalled();

		const widerCtx = ctxWith(undefined);
		expect(await handler(bash("npm test --watch"), widerCtx)).toEqual({
			block: true,
			reason: "declined by user",
		});
		expect(widerCtx.ui.select).toHaveBeenCalled();
		expect(existsSync(join(agentDir, "permissions.json"))).toBe(false);
	});

	test("an explicit ask rule remains a fresh checkpoint", async () => {
		const policy = JSON.stringify({
			schemaVersion: 1,
			rules: [{ tool: "bash", pattern: "npm test *", effect: "ask" }],
		});
		const { handler } = harness(policy);
		const first = ctxWith("Yes, once");
		expect(await handler(bash("npm test"), first)).toBeUndefined();
		expect(first.ui.select.mock.calls[0]?.[1]).not.toContain("Yes, for this session (exact request)");

		const second = ctxWith(undefined);
		expect(await handler(bash("npm test"), second)).toEqual({ block: true, reason: "declined by user" });
		expect(second.ui.select).toHaveBeenCalled();
	});

	test("a new deny revokes an exact-request session approval on the next call", async () => {
		const { agentDir, handler } = harness();
		expect(await handler(bash("npm test"), ctxWith("Yes, for this session (exact request)"))).toBeUndefined();
		writeFileSync(
			join(agentDir, "permissions.json"),
			JSON.stringify({
				schemaVersion: 1,
				rules: [{ tool: "bash", pattern: "npm test *", effect: "deny" }],
			}),
		);

		const ctx = { ui: uiThatMustNotPrompt() };
		expect(await handler(bash("npm test"), ctx)).toEqual({
			block: true,
			reason: "blocked by rule: deny bash npm test *",
		});
	});
});

describe("configured policy", () => {
	test("a configured allow rule permits a matching command without prompting", async () => {
		const policy = JSON.stringify({
			schemaVersion: 1,
			rules: [{ tool: "bash", pattern: "npm test *", effect: "allow" }],
		});
		const { handler } = harness(policy);
		const ctx = { ui: uiThatMustNotPrompt() };
		expect(await handler(bash("npm test --watch"), ctx)).toBeUndefined();
	});

	test("an actually invalid rules file is reported and conservative defaults ask", async () => {
		const { handler } = harness("{not-json");
		const ctx = ctxWith("Yes, once");
		expect(await handler(bash("npm test"), ctx)).toBeUndefined();
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("invalid permission policy"), "warning");
		expect(ctx.ui.select).toHaveBeenCalled();
	});
});

describe("tool routing", () => {
	test("read tools pass without any prompt in the current folder", async () => {
		const { handler } = harness();
		const ctx = { ui: uiThatMustNotPrompt(), cwd: process.cwd() };
		expect(await handler({ toolName: "ls", input: { path: "test" } }, ctx)).toBeUndefined();
	});

	test("edit gets the same menu with the path summarized", async () => {
		const { handler } = harness();
		const ctx = ctxWith(undefined);
		const result = await handler({ toolName: "edit", input: { path: "/tmp/report.md" } }, ctx);
		expect(result).toEqual({ block: true, reason: "declined by user" });
		expect(ctx.ui.select).toHaveBeenCalledWith(
			"Aïdi permission: edit",
			expect.anything(),
			expect.objectContaining({ description: "/tmp/report.md" }),
		);
	});
});

describe("audit residue", () => {
	test("records decisions without persisting raw commands, paths, or refusal text", async () => {
		const { agentDir, handler } = harness();
		await handler(bash("TOKEN=secret npm test"), ctxWith("Yes, for this session (exact request)"));
		await handler(
			{ toolName: "edit", input: { path: "/Users/alice/private/report.md" } },
			ctxWith("No, and tell the agent why", "contains client secret"),
		);

		const raw = readFileSync(join(agentDir, "permission-audit.jsonl"), "utf8");
		expect(raw).not.toContain("TOKEN=secret");
		expect(raw).not.toContain("/Users/alice/private/report.md");
		expect(raw).not.toContain("contains client secret");
		const entries = auditEntries(agentDir);
		expect(entries).toHaveLength(2);
		for (const entry of entries) {
			expect(entry.schemaVersion).toBe(1);
			expect(entry.requestFingerprint).toMatch(/^[0-9a-f]{64}$/);
			expect(["allow", "deny"]).toContain(entry.decision);
		}
	});

	test("audit write failures are visible instead of swallowed", async () => {
		const { agentDir, handler } = harness();
		mkdirSync(join(agentDir, "permission-audit.jsonl"));
		const ctx = ctxWith("Yes, once");
		expect(await handler(bash("npm test"), ctx)).toBeUndefined();
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("permission audit write failed"), "warning");
	});
});
