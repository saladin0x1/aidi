import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	discoverXonsh,
	hasFailed,
	type PendingXonshRun,
	prepareSandbox,
	startXonshRun,
	TaskSession,
	type XonshExecuteOptions,
	type XonshRunResult,
} from "../src/index.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

function caseFolder(): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-tasks-")));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "working"));
	writeFileSync(join(root, "case.json"), "{}\n");
	return root;
}

/** A run the test drives by hand. */
function fakeRun() {
	let finish!: (result: XonshRunResult) => void;
	let options!: XonshExecuteOptions;
	const cancel = vi.fn();
	const run: PendingXonshRun = {
		analysis: { ok: true, interpreter: "xonsh", version: "0.0.0", statements: [] },
		cancel,
		execute: (given) => {
			options = given;
			return new Promise((resolve) => (finish = resolve));
		},
	};
	return {
		run,
		cancel,
		write: (text: string | Buffer) => options.onOutput?.(Buffer.from(text as string)),
		exit: (exitCode: number) => finish({ status: "exited", exitCode, output: "", truncated: true }),
		aborted: () => options.signal?.aborted === true,
		finish: (result: XonshRunResult) => finish(result),
	};
}

const START = { command: "do it", limitMs: 1000 };

describe("task session (no external tools)", () => {
	test("returns at once, records the output and its hash, and reports the end once", async () => {
		const caseDir = caseFolder();
		const tasks = new TaskSession();
		const fake = fakeRun();
		const ended = vi.fn();
		tasks.onEnded(ended);
		const { id } = tasks.start(fake.run, { ...START, caseDir });
		expect(tasks.task(id)).toMatchObject({ state: "running", endedAt: null });
		expect(JSON.parse(readFileSync(join(caseDir, "tasks", id, "task.json"), "utf8"))).toMatchObject({ state: "running" });
		fake.write("one\n\u001b[31mtwo\u001b[0m\n");
		fake.exit(3);
		await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1));
		expect(ended.mock.calls[0]![0]).toMatchObject({ id, state: "exited", exitCode: 3 });
		expect(hasFailed(tasks.task(id))).toBe(true);
		expect((await tasks.output(id)).text).toBe("one\ntwo\n");
		const log = readFileSync(join(caseDir, "tasks", id, "output.log"));
		expect(JSON.parse(readFileSync(join(caseDir, "tasks", id, "task.json"), "utf8"))).toMatchObject({
			schemaVersion: 1,
			command: "do it",
			state: "exited",
			exitCode: 3,
			output: { bytes: log.length, droppedBytes: 0, sha256: createHash("sha256").update(log).digest("hex") },
		});
	});

	test("keeps the start and the end of a flood and says what is missing", async () => {
		const tasks = new TaskSession({ maxOutputBytes: 10 });
		const fake = fakeRun();
		const { id } = tasks.start(fake.run, { ...START, caseDir: caseFolder() });
		fake.write("0123456789");
		for (let i = 0; i < 40; i++) fake.write("x".repeat(4096));
		fake.write("THE END");
		fake.exit(0);
		await vi.waitFor(() => expect(tasks.task(id).endedAt).not.toBeNull());
		const log = readFileSync(tasks.task(id).outputPath, "utf8");
		const dropped = 40 * 4096 + 7 - 64 * 1024;
		expect(tasks.task(id).droppedBytes).toBe(dropped);
		expect(log.startsWith(`0123456789\n[Aidi left out ${dropped} bytes here]\n`)).toBe(true);
		expect(log.endsWith("THE END")).toBe(true);
	});

	test("reads by offset without splitting characters, and waits for more", async () => {
		const tasks = new TaskSession();
		const fake = fakeRun();
		const { id } = tasks.start(fake.run, { ...START, caseDir: caseFolder() });
		const bytes = Buffer.from("aé");
		fake.write(bytes.subarray(0, 2));
		const first = await tasks.output(id, 0);
		expect(first).toMatchObject({ text: "a", nextOffset: 1 });
		setTimeout(() => fake.write(bytes.subarray(2)), 20);
		expect((await tasks.output(id, 2, 5000)).nextOffset).toBeGreaterThanOrEqual(2);
		expect((await tasks.output(id, first.nextOffset)).text).toBe("é");
		fake.exit(0);
	});

	test("a listener that fails does not undo a start or hide an end", async () => {
		const tasks = new TaskSession();
		const ended = vi.fn();
		const broken = () => {
			throw new Error("no screen");
		};
		tasks.subscribe(broken);
		tasks.onEnded(broken);
		tasks.onEnded(ended);
		const fake = fakeRun();
		const { id } = tasks.start(fake.run, { ...START, caseDir: caseFolder() });
		fake.exit(0);
		await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(expect.objectContaining({ id, state: "exited" })));
	});

	test("refuses a task over the limit and cancels its run", () => {
		const caseDir = caseFolder();
		const tasks = new TaskSession({ maxRunning: 1 });
		tasks.start(fakeRun().run, { ...START, caseDir });
		const second = fakeRun();
		expect(() => tasks.start(second.run, { ...START, caseDir })).toThrow(/already running/);
		expect(second.cancel).toHaveBeenCalled();
	});

	test("does not write through a link that leaves the case", () => {
		const caseDir = caseFolder();
		const elsewhere = caseFolder();
		symlinkSync(elsewhere, join(caseDir, "tasks"));
		const fake = fakeRun();
		expect(() => new TaskSession().start(fake.run, { ...START, caseDir })).toThrow(/not a folder/);
		expect(fake.cancel).toHaveBeenCalled();
	});

	test("a stop that cannot be confirmed is not reported as done", async () => {
		const tasks = new TaskSession({ stopWaitMs: 20 });
		const fake = fakeRun();
		const { id } = tasks.start(fake.run, { ...START, caseDir: caseFolder() });
		expect(await tasks.stop(id, "user")).toMatchObject({ state: "stopping", stoppedBy: "user", endedAt: null });
		expect(fake.aborted()).toBe(true);
		fake.finish({ status: "aborted", output: "", truncated: false });
		await vi.waitFor(() => expect(tasks.task(id).state).toBe("stopped"));
	});

	test("closing stops everything and refuses new tasks", async () => {
		const caseDir = caseFolder();
		const tasks = new TaskSession({ stopWaitMs: 20 });
		const fake = fakeRun();
		tasks.start(fake.run, { ...START, caseDir });
		await tasks.close();
		expect(fake.aborted()).toBe(true);
		expect(() => tasks.start(fakeRun().run, { ...START, caseDir })).toThrow(/closing/);
	});
});

const discovery = process.platform === "darwin" ? discoverXonsh() : ({ ok: false, reason: "not macOS" } as const);
if (!discovery.ok) console.warn(`skipping real xonsh tasks: ${discovery.reason}`);

describe.skipIf(!discovery.ok)("task session with the sandboxed xonsh", () => {
	const start = async (tasks: TaskSession, caseDir: string, command: string, limitMs = 30_000) => {
		if (!discovery.ok) throw new Error("unreachable");
		const run = await startXonshRun(discovery.installation, prepareSandbox(caseDir, []), command);
		return tasks.start(run, { command, caseDir, limitMs });
	};
	const setup = () => {
		const tasks = new TaskSession();
		cleanup.push(() => tasks.close());
		return { tasks, caseDir: caseFolder() };
	};
	const end = (tasks: TaskSession, id: string) =>
		vi.waitFor(() => expect(tasks.task(id).endedAt).not.toBeNull(), { timeout: 15_000, interval: 50 });

	test("streams output while running, then ends with the exit code", async () => {
		const { tasks, caseDir } = setup();
		const { id } = await start(tasks, caseDir, "echo first\nsleep 1\necho second");
		expect((await tasks.output(id, 0, 10_000)).text).toBe("first\n");
		expect(tasks.task(id).state).toBe("running");
		await end(tasks, id);
		expect((await tasks.output(id, 0)).text).toBe("first\nsecond\n");
		expect(tasks.task(id)).toMatchObject({ state: "exited", exitCode: 0 });
	});

	test("is stopped with everything it started, and at its time limit", async () => {
		const { tasks, caseDir } = setup();
		const stopped = await start(tasks, caseDir, "echo up\nsleep 300");
		await tasks.output(stopped.id, 0, 10_000);
		expect(await tasks.stop(stopped.id, "agent")).toMatchObject({ state: "stopped", stoppedBy: "agent" });
		const slow = await start(tasks, caseDir, "sleep 300", 500);
		await end(tasks, slow.id);
		expect(tasks.task(slow.id).state).toBe("timed-out");
	});

	test("a command cannot change its own record", async () => {
		const { tasks, caseDir } = setup();
		const { id } = await start(tasks, caseDir, `echo forged > ${join(caseDir, "tasks", "forged")}`);
		await end(tasks, id);
		expect(hasFailed(tasks.task(id))).toBe(true);
		expect(existsSync(join(caseDir, "tasks", "forged"))).toBe(false);
	});

	test("a task dies when the harness is killed", async () => {
		const caseDir = caseFolder();
		const script = join(caseDir, "harness.mjs");
		const module = fileURLToPath(new URL("../src/index.ts", import.meta.url));
		writeFileSync(
			script,
			`import { discoverXonsh, prepareSandbox, startXonshRun, TaskSession } from ${JSON.stringify(module)};
const found = discoverXonsh();
const run = await startXonshRun(found.installation, prepareSandbox(${JSON.stringify(caseDir)}, []), "import os, subprocess\\nleft = subprocess.Popen(['sleep', '300'], start_new_session=True)\\nprint(os.getpid(), left.pid, flush=True)\\nsleep 300");
const tasks = new TaskSession();
const { id } = tasks.start(run, { command: "x", caseDir: ${JSON.stringify(caseDir)}, limitMs: 300000 });
console.log((await tasks.output(id, 0, 15000)).text.trim());
setInterval(() => {}, 1000);
`,
		);
		const harness = spawn(process.execPath, ["--conditions=source", script], { stdio: ["ignore", "pipe", "inherit"] });
		cleanup.push(() => void harness.kill("SIGKILL"));
		// The runner, and a process that left its group.
		const pids = await new Promise<number[]>((resolve) =>
			harness.stdout.once("data", (data) => resolve(String(data).trim().split(" ").map(Number))),
		);
		expect(pids).toHaveLength(2);
		for (const pid of pids) expect(() => process.kill(pid, 0)).not.toThrow();
		harness.kill("SIGKILL");
		await vi.waitFor(
			() => {
				for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
			},
			{ timeout: 5000 },
		);
	});
});
