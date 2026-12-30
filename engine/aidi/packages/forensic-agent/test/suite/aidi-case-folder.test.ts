/** The case of the session's folder in the real agent loop, with a scripted model (ADR 0009). */
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type JsonObject } from "@aidi/ai";
import { CaseHome, discoverXonsh, type EvidenceLimits, type GuestSession, readCase } from "@aidi/tool-adapters";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaseFolders } from "../../src/extensions/aidi/case-folders.ts";
import permissionGate from "../../src/extensions/aidi/permission-gate.ts";
import { initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext, getMessageText, type Harness } from "./harness.ts";

const YES = "Yes, use this folder as a case";
const NO = "No, do not read files here";

initTheme("dark");
let root: string;
const harnesses: Harness[] = [];
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "aidi-folder-"));
	mkdirSync(join(root, "agent"));
	vi.stubEnv("AIDI_CODING_AGENT_DIR", join(root, "agent"));
});
afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

/** A session whose user gives `answers` in order; any further question fails the test. */
async function setup(answers: string[], options: { limits?: EvidenceLimits; mode?: "tui" | "print" | "rpc" } = {}) {
	const home = new CaseHome(join(root, "home"));
	const guests = { list: () => [], subscribe: () => () => {}, close: async () => {} } as unknown as GuestSession;
	const harness = await createHarness({
		extensionFactories: [
			(pi) =>
				permissionGate(pi as never, {
					guests,
					cases: new CaseFolders({ home, ...(options.limits ? { limits: options.limits } : {}) }),
				}),
		],
		initialActiveToolNames: ["read", "grep", "ls", "xonsh"],
	});
	harnesses.push(harness);
	const folder = harness.tempDir;
	const select = vi.fn(async (title: string, choices: string[]) => {
		const answer = answers.shift();
		if (answer === undefined || !choices.includes(answer)) throw new Error(`unexpected question: ${title}`);
		return answer;
	});
	const notify = vi.fn();
	const start = () =>
		harness.session.bindExtensions(
			options.mode === "print"
				? { mode: "print" }
				: { mode: options.mode ?? "tui", uiContext: createTestUiContext({ select, notify }) },
		);
	/** Runs one tool call and returns its result text. */
	const call = async (name: string, args: JsonObject) => {
		let prompt = "";
		harness.appendResponses([
			async (context) => {
				prompt = JSON.stringify(context.messages.filter((message) => message.role === "system"));
				return fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
			},
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = harness.session.messages.findLast((message) => message.role === "toolResult");
		return { text: getMessageText(result), isError: (result as { isError?: boolean }).isError === true, prompt };
	};
	const records = () => {
		const location = home.locate(folder);
		if (location.kind !== "found") throw new Error(`no case: ${location.kind}`);
		return location.caseDir;
	};
	return { harness, folder, home, select, notify, start, call, records };
}

describe("the first start in a folder", () => {
	it("asks once, names the provider and the place of the records, and writes nothing in the folder", async () => {
		const { folder, select, start, records, harness } = await setup([YES]);
		const before = readdirSync(folder);
		await start();
		expect(select).toHaveBeenCalledTimes(1);
		const question = select.mock.calls[0]![0];
		expect(question).toContain(harness.session.model!.provider);
		expect(question).toContain(join(root, "home", "cases"));
		expect(readdirSync(folder)).toEqual(before);
		expect(readFileSync(join(records(), "audit", "audit.jsonl"), "utf8")).toContain(harness.session.model!.id);
	});

	it("declining keeps the folder's files closed, but names can be listed", async () => {
		const { folder, home, start, call } = await setup([NO]);
		writeFileSync(join(folder, "note.txt"), "SECRET");
		await start();
		for (const [tool, args] of [
			["read", { path: "note.txt" }],
			["grep", { pattern: "SECRET" }],
			["xonsh", { command: "cat note.txt" }],
		] as const) {
			const result = await call(tool, args);
			expect(result.isError, tool).toBe(true);
			expect(result.text).toContain("did not make this folder a case");
			expect(result.text).not.toContain("SECRET");
		}
		expect((await call("ls", {})).text).toContain("note.txt");
		expect(home.locate(folder).kind).toBe("none");
	});

	it("an RPC client is asked with the first message, because it cannot answer during startup", async () => {
		const { folder, start, call, select } = await setup([YES], { mode: "rpc" });
		writeFileSync(join(folder, "note.txt"), "words");
		await start();
		expect(select).not.toHaveBeenCalled();
		expect((await call("read", { path: "note.txt" })).text).toContain("words");
		expect(select).toHaveBeenCalledTimes(1);
	});

	it("without a user to ask, the answer is no", async () => {
		const { folder, start, call } = await setup([], { mode: "print" });
		writeFileSync(join(folder, "note.txt"), "SECRET");
		await start();
		const { text, isError } = await call("read", { path: "note.txt" });
		expect(isError).toBe(true);
		expect(text).toContain("aidi case init");
	});
});

describe("reading a file of the case folder", () => {
	it("registers it first and reads the frozen copy", async () => {
		const { folder, start, call, records } = await setup([YES]);
		writeFileSync(join(folder, "note.txt"), "version one\n");
		await start();
		expect(readdirSync(join(records(), "evidence"))).toEqual([]);
		const first = await call("read", { path: "note.txt" });
		expect(first.text).toContain("version one");
		expect(first.text).toContain("[Aïdi: Registered 1 file as evidence. Saved as R1.]");
		expect(first.text).not.toContain(records());
		expect(readCase(records()).listEvidence()).toHaveLength(1);

		// Unchanged: no second registration. Changed: new evidence, and the new content.
		expect((await call("read", { path: join(folder, "note.txt") })).text).not.toContain("Registered");
		appendFileSync(join(folder, "note.txt"), "version two\n");
		expect((await call("read", { path: "note.txt" })).text).toContain("version two");
		expect(readCase(records()).listEvidence()).toHaveLength(2);

		rmSync(join(folder, "note.txt"));
		const gone = await call("read", { path: "note.txt" });
		expect(gone.text).toContain("version two");
		expect(gone.text).toContain("The original is gone");
		expect((await call("read", { path: "never-there.txt" })).isError).toBe(true);
	});

	it("reads nothing outside the folder, neither by a link nor by its path", async () => {
		const { folder, start, call, records } = await setup([YES]);
		writeFileSync(join(root, "outside.txt"), "OUTSIDE");
		symlinkSync(join(root, "outside.txt"), join(folder, "link.txt"));
		await start();
		const link = await call("read", { path: "link.txt" });
		expect(link.isError).toBe(true);
		expect(link.text).toContain("link.txt is outside the current folder");
		// `read` sees the current folder and nothing else, so naming the file directly fails too.
		const outside = await call("read", { path: join(root, "outside.txt") });
		expect(outside.isError).toBe(true);
		expect(outside.text).not.toContain("OUTSIDE");
		expect(readCase(records()).listEvidence()).toHaveLength(0);
	});

	it("grep registers what it searches, shows the original names, and says what it left out", async () => {
		const { folder, start, call, records } = await setup([YES]);
		mkdirSync(join(folder, "logs"));
		writeFileSync(join(folder, "logs", "a.log"), "needle\n");
		writeFileSync(join(folder, "other.txt"), "needle\n");
		symlinkSync("/etc", join(folder, "etc"));
		await start();
		const inLogs = await call("grep", { pattern: "needle", path: "logs" });
		expect(inLogs.text).toMatch(/^a\.log:1: needle/);
		expect(readCase(records()).listEvidence()).toHaveLength(1);
		const all = await call("grep", { pattern: "needle" });
		expect(all.text).toContain("logs/a.log:1: needle");
		expect(all.text).toContain("other.txt:1: needle");
		expect(all.text).toContain("Links are not followed: etc.");
	});

	it("asks before registering a lot, and registers nothing when the user says no", async () => {
		const answers = [YES, "No, and tell the agent why", "Yes, once"];
		const { folder, start, call, select, records } = await setup(answers, {
			limits: { askAboveFiles: 2, askAboveBytes: 1000 },
		});
		for (const name of ["a", "b", "c"]) writeFileSync(join(folder, name), "needle\n");
		await start();
		expect((await call("grep", { pattern: "needle" })).isError).toBe(true);
		expect(select.mock.calls[1]![0]).toContain("first hashes and freezes 3 files, 21 bytes");
		expect(readCase(records()).listEvidence()).toHaveLength(0);
		expect((await call("grep", { pattern: "needle" })).text).toContain("Registered 3 files as evidence.");
		// Registered now, so nothing is left to ask about.
		expect((await call("grep", { pattern: "needle" })).isError).toBe(false);
	});
});

describe.skipIf(!discoverXonsh().ok)("xonsh in the case folder, with the real sandbox", () => {
	it("starts among the frozen copies, cannot reach the originals, and writes only in the case", async () => {
		const { folder, start, call, records } = await setup([YES, "Yes, once", "Yes, once", "Yes, once"]);
		writeFileSync(join(folder, "note.txt"), "frozen words\n");
		await start();
		const relative = await call("xonsh", { command: "cat note.txt" });
		expect(relative.text).toContain("frozen words");
		expect(relative.text).toContain("Registered 1 file as evidence.");
		expect(relative.prompt).toContain(join(records(), "working"));

		const original = await call("xonsh", { command: `cat ${join(folder, "note.txt")}` });
		expect(original.isError).toBe(true);
		expect(original.text).toContain("Operation not permitted");

		await call("xonsh", { command: `cp note.txt ${join(records(), "working", "copy.txt")}` });
		expect(readFileSync(join(records(), "working", "copy.txt"), "utf8")).toBe("frozen words\n");
		expect(existsSync(join(folder, "working"))).toBe(false);
	}, 60_000);
});
