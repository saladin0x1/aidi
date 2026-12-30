import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CaseHome, discoverTypst, drawPdf, readCase } from "@aidi/tool-adapters";
import { afterEach, expect, test, vi } from "vitest";
import { CaseFolders } from "../src/extensions/aidi/case-folders.ts";
import permissionGate from "../src/extensions/aidi/permission-gate.ts";
import { type ReportPort, Reports } from "../src/extensions/aidi/report-tools.ts";
import type { VmToolDefinition, VmToolResult } from "../src/extensions/aidi/vm-tools.ts";
import { fakeExtensionApi } from "./aidi-fake-extension-api.ts";

type Handler = (event: any, ctx: object) => Promise<any>;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		execFileSync("/usr/bin/chflags", ["-R", "nouchg", dir]);
		rmSync(dir, { recursive: true, force: true });
	}
	delete process.env.AIDI_CODING_AGENT_DIR;
});

function setup(options: { port?: Partial<ReportPort>; rules?: object[]; isCase?: boolean } = {}) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-report-tools-")));
	dirs.push(root);
	process.env.AIDI_CODING_AGENT_DIR = join(root, "agent");
	mkdirSync(join(root, "agent"));
	if (options.rules) {
		const policy = { schemaVersion: 1, rules: options.rules };
		writeFileSync(join(root, "agent", "permissions.json"), JSON.stringify(policy));
	}
	const folder = join(root, "intake");
	mkdirSync(folder);
	writeFileSync(join(folder, "sample.elf"), `made-up beacon id-7 ${"x".repeat(4076)}`);
	writeFileSync(join(folder, "clean.elf"), "nothing to see");
	const home = new CaseHome(join(root, "home"));
	const caseDir = options.isCase === false ? undefined : home.create(folder);
	const port: ReportPort = {
		discover: () => ({ ok: true, installation: { path: "/typst", version: "0.14.2" } }),
		draw: vi.fn(async (_typst, { folder, output }) => writeFileSync(join(folder, output), "%PDF-")),
		open: vi.fn(),
		now: () => Date.UTC(2026, 11, 30),
		home: join(root, "home"),
		...options.port,
	};
	const fake = fakeExtensionApi();
	permissionGate(fake.api, {
		cases: new CaseFolders({ home }),
		reports: (cases) => new Reports(cases, port),
	});
	const ctx = {
		ui: { select: vi.fn(async () => undefined), input: vi.fn(), notify: vi.fn() },
		cwd: folder,
		hasUI: options.isCase !== false,
		model: { provider: "zai", id: "glm-5.4" },
	};
	let calls = 0;
	/** One tool call the way the engine makes it: gate, tool, result. */
	const call = async (toolName: string, input: object, answer?: string): Promise<VmToolResult> => {
		const event = { toolName, toolCallId: `call-${++calls}`, input };
		const blocked = await (fake.handlers.get("tool_call") as Handler)(event, ctx);
		if (blocked?.block) return { content: [{ type: "text", text: blocked.reason }], details: {}, isError: true };
		const tool = fake.tools.get(toolName) as VmToolDefinition | undefined;
		const result = tool
			? await tool.execute(event.toolCallId, event.input, undefined, undefined, ctx as never)
			: { content: [{ type: "text" as const, text: answer ?? "" }], details: {}, isError: false };
		const changed = await (fake.handlers.get("tool_result") as Handler)({ ...event, ...result }, ctx);
		return { ...result, ...changed };
	};
	const command = (args: string) =>
		(fake.commands.get("report") as { handler: (args: string, ctx: object) => Promise<void> }).handler(args, ctx);
	return { root, caseDir: caseDir!, call, command, ctx, port, handlers: fake.handlers };
}

const textOf = (result: VmToolResult) => result.content.map(({ text }) => text).join("\n");
const ANSWER = "00401000 call connect\nbeacon.example.com port 4444";
const finding = {
	file: "sample.elf",
	claim: "It connects to `beacon.example.com` on port 4444.",
	from: ["R1"],
	confidence: "high",
};
const draft = {
	title: "Phones Home",
	lede: "A small program that calls a stranger. [F1]",
	file: "sample.elf",
	what: "A program that opens a connection.",
	worry: "Yes. It uses port 4444. [R1]",
	action: "Cut the network.",
	sections: [{ title: "The call", blocks: [{ kind: "text", text: "It calls `connect`. [R1]" }] }],
	yara: {
		name: "Made_Up_Beacon",
		description: "A made-up program",
		variants: [
			{
				label: "as it arrives",
				file: "sample.elf",
				strings: [
					{ name: "beacon", text: "made-up beacon", why: "The author's own word" },
					{ name: "id", text: " id-7 xxx", why: "Its mark" },
				],
			},
		],
	},
	limits: "It was never run.",
};

test("from the first look at a file to a report, without a question to the user", async () => {
	const { caseDir, call, command, ctx, port } = setup();
	expect(textOf(await call("read", { path: "sample.elf" }, ANSWER))).toContain("Saved as R1.");
	expect(textOf(await call("finding_add", finding))).toMatch(/^Saved as F1\./);
	const written = await call("report_write", draft);
	expect(textOf(written)).toMatch(/every number in it was found.*\/report opens it/s);
	expect(written.isError).toBe(false);
	expect(ctx.ui.select).not.toHaveBeenCalled();

	const folder = join(caseDir, "reports", "1");
	expect(readdirSync(folder).sort()).toEqual([
		"phones-home-print.pdf",
		"phones-home.pdf",
		"phones-home.yar",
		"report.json",
		"report.typ",
	]);
	const data = JSON.parse(readFileSync(join(folder, "report.json"), "utf8"));
	expect(data).toMatchObject({ title: "Phones Home", model: "zai/glm-5.4", analyst: null, written: "2026-12-30" });
	expect(readFileSync(join(folder, "phones-home.yar"), "utf8")).toBe(data.yara.text);
	expect(data.yara.text).toMatch(/^rule Made_Up_Beacon\n\{/);
	expect(data.file).toMatchObject({ name: "sample.elf", size: "4,096" });
	expect(readCase(caseDir).listFindings()).toMatchObject([{ state: "recorded" }]);

	await command("");
	expect(port.open).toHaveBeenLastCalledWith(join(folder, "phones-home.pdf"));
	await command("print");
	expect(port.open).toHaveBeenLastCalledWith(join(folder, "phones-home-print.pdf"));
});

test("an invented value stops a finding and a report, and nothing is saved", async () => {
	const { caseDir, call } = setup();
	await call("read", { path: "sample.elf" }, ANSWER);
	const claimed = await call("finding_add", { ...finding, claim: "It connects on port 4445." });
	expect(claimed.isError).toBe(true);
	expect(textOf(claimed)).toMatch(/not saved.*"4445" not found in R1/s);

	const written = await call("report_write", { ...draft, lede: "It has 12 tricks. [R1]", limits: undefined });
	expect(textOf(written)).toMatch(/not written/);
	expect(textOf(written)).toMatch(/limits must be a non-empty text/);
	const again = await call("report_write", { ...draft, lede: "It has 12 tricks. [R1]" });
	expect(textOf(again)).toMatch(/lede: "12" not found in R1/);
	expect(readCase(caseDir).listFindings()).toEqual([]);
	expect(readdirSync(join(caseDir, "reports"))).toEqual([]);
});

test("without Typst the agent is told so before it writes anything", async () => {
	const discover = () => ({
		ok: false as const,
		reason: "Typst is not installed; install it with: brew install typst",
	});
	const { call } = setup({ port: { discover } });
	expect(textOf(await call("report_write", {}))).toMatch(/brew install typst.*Tell the user/);
});

test("a deny rule wins, and a folder that is no case gets neither tool", async () => {
	const denied = setup({ rules: [{ tool: "report_write", pattern: "*", effect: "deny" }] });
	expect((await denied.call("report_write", draft)).isError).toBe(true);
	const closed = setup({ isCase: false });
	expect(textOf(await closed.call("finding_add", finding))).toMatch(/not a case/);
	expect(textOf(await closed.call("report_write", draft))).toMatch(/not a case/);
	await closed.command("");
	expect(closed.ctx.ui.notify).toHaveBeenLastCalledWith(expect.stringMatching(/no report yet/), "info");
});

test("/report by puts a name on the next report", async () => {
	const { caseDir, call, command } = setup();
	await command("by  Ada Example ");
	await call("read", { path: "sample.elf" }, ANSWER);
	await call("finding_add", finding);
	await call("report_write", draft);
	expect(JSON.parse(readFileSync(join(caseDir, "reports", "1", "report.json"), "utf8")).analyst).toBe("Ada Example");
});

test("the agent is told to finish with a report only when it can write one", async () => {
	const prompt = async (selectedTools: string[], isCase = true) => {
		const { handlers, ctx } = setup({ isCase });
		const event = { systemPromptOptions: { sections: {} as Record<string, string>, selectedTools } };
		await (handlers.get("before_agent_start") as Handler)(event, ctx);
		return event.systemPromptOptions.sections.reporting;
	};
	expect(await prompt(["read", "report_write"])).toMatch(/without being asked/);
	expect(await prompt(["read"])).toBeUndefined();
	expect(await prompt(["report_write"], false)).toBeUndefined();
});

test.skipIf(!discoverTypst().ok)("draws real PDFs with the shipped template and fonts", async () => {
	const { caseDir, call } = setup({ port: { discover: discoverTypst, draw: drawPdf } });
	await call("read", { path: "sample.elf" }, ANSWER);
	await call("finding_add", finding);
	expect((await call("report_write", draft)).isError).toBe(false);
	for (const name of ["phones-home.pdf", "phones-home-print.pdf"]) {
		const pdf = join(caseDir, "reports", "1", name);
		expect(existsSync(pdf) && readFileSync(pdf).subarray(0, 5).toString()).toBe("%PDF-");
	}
});

test("a report needs a rule that matches its file, or the reason why there is none", async () => {
	const { caseDir, call } = setup();
	await call("read", { path: "sample.elf" }, ANSWER);
	await call("read", { path: "clean.elf" }, "nothing to see");
	await call("finding_add", finding);
	expect(textOf(await call("report_write", { ...draft, yara: undefined }))).toMatch(/yara: suggest a rule/);
	const wrong = structuredClone(draft);
	wrong.yara.variants[0]!.strings[0]!.text = "made-up bacon";
	expect(textOf(await call("report_write", wrong))).toMatch(/strings\[0\] is not in sample.elf/);
	expect(readdirSync(join(caseDir, "reports"))).toEqual([]);

	expect((await call("report_write", { ...draft, yara: undefined, noRule: "It is ordinary." })).isError).toBe(false);
	expect(existsSync(join(caseDir, "reports", "1", "phones-home.yar"))).toBe(false);
	expect((await call("report_write", draft)).isError).toBe(false);
	const data = JSON.parse(readFileSync(join(caseDir, "reports", "2", "report.json"), "utf8"));
	expect(data.yara).toMatchObject({ files: ["sample.elf"], others: 1, hits: [] });
});
