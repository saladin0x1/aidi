import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLAN_TOOLS, registerPlanTools } from "../src/extensions/aidi/plan-tools.ts";
import type { VmToolDefinition } from "../src/extensions/aidi/vm-tools.ts";

/** Captures the single tool registerPlanTools registers. */
function registerAndGet(): VmToolDefinition {
	let captured: VmToolDefinition | undefined;
	// registerPlanTools only uses registerTool; the rest satisfies the shape.
	registerPlanTools({
		on: () => {},
		registerCommand: () => {},
		registerTool: (t: VmToolDefinition) => {
			captured = t;
		},
	} as never);
	if (!captured) throw new Error("plan_panel was not registered");
	return captured;
}

type PaneCall = { open: boolean; content?: { title: string; text: string } };

function run(tool: VmToolDefinition, params: unknown, mode: "tui" | "print", calls: PaneCall[]) {
	const ctx = {
		mode,
		ui: {
			setPlanPane: (open: boolean, content?: { title: string; text: string }) => {
				calls.push({ open, content });
			},
		},
	};
	return tool.execute("call-1", params, undefined, undefined, ctx as never);
}

describe("plan_panel tool", () => {
	it("registers exactly the plan_panel name", () => {
		expect([...PLAN_TOOLS]).toEqual(["plan_panel"]);
		expect(registerAndGet().name).toBe("plan_panel");
	});

	it("opens the pane in the TUI without a file", async () => {
		const calls: PaneCall[] = [];
		const result = await run(registerAndGet(), {}, "tui", calls);
		expect(calls).toEqual([{ open: true, content: undefined }]);
		expect(result.isError).toBe(false);
		expect(result.details).toMatchObject({ shown: true });
	});

	it("closes the pane when close is true", async () => {
		const calls: PaneCall[] = [];
		const result = await run(registerAndGet(), { close: true }, "tui", calls);
		expect(calls).toEqual([{ open: false, content: undefined }]);
		expect(result.details).toMatchObject({ shown: false });
	});

	it("does nothing outside the interactive TUI", async () => {
		const calls: PaneCall[] = [];
		const result = await run(registerAndGet(), {}, "print", calls);
		expect(calls).toEqual([]);
		expect(result.details).toMatchObject({ shown: false });
	});
});

describe("plan_panel tool file loading", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "aidi-plan-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("loads a plan file's content into the pane", async () => {
		const file = join(dir, "plan.txt");
		writeFileSync(file, "# Examination plan\nhash the sample first\n");
		const calls: PaneCall[] = [];
		const result = await run(registerAndGet(), { file }, "tui", calls);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.open).toBe(true);
		expect(calls[0]?.content?.title).toBe("plan.txt");
		expect(calls[0]?.content?.text).toContain("hash the sample first");
		expect(result.details).toMatchObject({ shown: true, file, truncated: false });
	});

	it("reports cleanly when the file cannot be read", async () => {
		const calls: PaneCall[] = [];
		const result = await run(registerAndGet(), { file: join(dir, "missing.txt") }, "tui", calls);
		expect(calls).toEqual([]);
		expect(result.details).toMatchObject({ shown: false });
	});
});
