import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { GuestSession, plainText } from "../src/guest-session.ts";
import { startVmd, type VmdGuest } from "../src/vmd.ts";

const REAL = fileURLToPath(new URL("../../../apps/vmd/bin/aidi-vmd", import.meta.url));
const IMAGE = "a".repeat(64);

describe("plainText", () => {
	test("removes escape sequences and control characters a guest could aim at a terminal", () => {
		expect(plainText("\x1b[31mred\x1b[0m\r\n\x1b]0;title\x07ok\x1b]52;c;QUJD\x1b\\\x07\t\x9b2J\u202Eend")).toBe("red\nok\t2Jend");
	});
});

describe.skipIf(!existsSync(REAL))("guests with the real helper and a blank disk", () => {
	let home: string;
	const runs = () => (existsSync(join(home, "runs")) ? readdirSync(join(home, "runs")) : []);

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "aidi-guests-"));
		const dir = join(home, "images", IMAGE);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "disk.raw"), Buffer.alloc(1024 * 1024));
		chmodSync(join(dir, "disk.raw"), 0o444);
		writeFileSync(
			join(dir, "manifest.json"),
			JSON.stringify({
				schemaVersion: 1, recipe: "blank", release: "1", publisher: "test", arch: process.arch === "arm64" ? "arm64" : "x86_64",
				source: { url: "https://images.invalid/a", format: "qcow2", bytes: 1, sha256: IMAGE, obtained: "local-file", hashOrigin: "test" },
				disk: { file: "disk.raw", bytes: 1024 * 1024, sha256: IMAGE }, bakedAt: "2026-12-23", bakedBy: { aidi: "0", node: "0" },
			}),
		);
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	test("numbers events, refuses wrong transitions, and cleans up when its input closes", async () => {
		const states: string[] = [];
		const client = await startVmd(REAL, { homeDir: home, onGuest: (guest: VmdGuest) => states.push(guest.state) });
		await expect(client.createGuest("g1", "b".repeat(64), "run")).rejects.toMatchObject({ code: -32003 });
		await expect(client.createGuest("../g1", IMAGE, "run")).rejects.toMatchObject({ code: -32602 });
		expect((await client.createGuest("g1", IMAGE, "run")).state).toBe("creating");
		await expect(client.createGuest("g1", IMAGE, "run")).rejects.toMatchObject({ code: -32001 });
		await expect(client.operateGuest("vm.stop", "g1")).rejects.toMatchObject({ code: -32002 });
		await client.operateGuest("vm.start", "g1");
		await expect.poll(() => states.at(-1), { timeout: 10_000 }).toBe("running");
		await expect(client.operateGuest("vm.start", "g1")).rejects.toMatchObject({ code: -32002 });
		await expect(client.operateGuest("vm.destroy", "g1")).rejects.toMatchObject({ code: -32002 });
		expect((await client.guests()).map(({ vm, state }) => [vm, state])).toEqual([["g1", "running"]]);
		expect(states).toEqual(["creating", "booting", "running"]);
		expect(await client.close()).toEqual({ code: 0, signal: null });
		expect(runs()).toEqual([]);
	}, 30_000);

	test("answers a repeated operation with its first receipt and refuses a reused id", async () => {
		const child: ChildProcess = spawn(REAL, [], { env: { AIDI_VMD_HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
		const replies: { id?: number; result?: unknown; error?: { code: number } }[] = [];
		let text = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			text += chunk.toString();
			const lines = text.split("\n");
			text = lines.pop() ?? "";
			for (const line of lines) replies.push(JSON.parse(line));
		});
		const send = (id: number, vm: string) =>
			child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "vm.create", params: { operation: "op", vm, image: IMAGE, purpose: "run", screen: false } })}\n`);
		send(1, "g1");
		send(2, "g1");
		send(3, "g2");
		await expect.poll(() => replies.filter((reply) => reply.id !== undefined).length, { timeout: 10_000 }).toBe(3);
		const by = (id: number) => replies.find((reply) => reply.id === id);
		expect(by(1)?.result).toBeDefined();
		expect(by(2)?.result).toEqual(by(1)?.result);
		expect(by(3)?.error?.code).toBe(-32001);
		expect(runs()).toEqual(["g1"]);
		const exited = new Promise((resolve) => child.once("exit", resolve));
		child.kill("SIGTERM");
		await exited;
		expect(runs()).toEqual([]);
	}, 30_000);

	test("hands the warm guest over once, and shows only guests with a screen", async () => {
		const session = new GuestSession({ helperPath: REAL, homeDir: home });
		try {
			const warm = await session.warm("blank");
			await expect(session.warm("blank")).rejects.toThrow("already warm");
			expect(session.list()).toMatchObject([{ spare: true, screen: true }]);
			// Two at once: only one of them may get it.
			const [first, second] = await Promise.all([session.start("blank"), session.start("blank")]);
			expect([first.vm, second.vm].filter((vm) => vm === warm.vm)).toHaveLength(1);
			expect(session.list().every(({ spare }) => !spare)).toBe(true);
			const cold = first.vm === warm.vm ? second.vm : first.vm;
			await expect(session.show(cold)).rejects.toMatchObject({ code: -32002 });
			await expect(session.show("vm-none")).rejects.toThrow("no guest");
		} finally {
			await session.close();
		}
		expect(runs()).toEqual([]);
	}, 30_000);

	test("reports what a killed helper left as orphaned, and removes it on request", async () => {
		const child = spawn(REAL, [], { env: { AIDI_VMD_HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
		child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "vm.create", params: { operation: "op", vm: "g1", image: IMAGE, purpose: "run", screen: false } })}\n`);
		await expect.poll(() => existsSync(join(home, "runs", "g1", "seed.iso")), { timeout: 10_000 }).toBe(true);

		const client = await startVmd(REAL, { homeDir: home });
		expect(await client.guests()).toEqual([]); // held by a live helper
		const exited = new Promise((resolve) => child.once("exit", resolve));
		child.kill("SIGKILL");
		await exited;
		expect(await client.guests()).toMatchObject([{ vm: "g1", state: "orphaned", image: null }]);
		await client.operateGuest("vm.destroy", "g1");
		expect(runs()).toEqual([]);
		await client.close();
	}, 30_000);

	test("a session starts, reads, and closes guests, and names what is baked", async () => {
		const session = new GuestSession({ helperPath: REAL, homeDir: home });
		await expect(session.start("missing")).rejects.toThrow("baked: blank");
		expect(await session.images()).toContainEqual({ recipe: "blank", release: "1", status: "ready", diskBytes: 1024 * 1024, sha256: IMAGE });
		expect((await session.images()).find(({ recipe }) => recipe === "ubuntu-24.04")?.status).toMatch(/^not /);
		mkdirSync(join(home, "runs", "left-behind"), { recursive: true });
		writeFileSync(join(home, "runs", "left-behind", "lock"), "");
		await session.findOrphans();
		expect(session.list().map(({ guest }) => [guest.vm, guest.state])).toEqual([["left-behind", "orphaned"]]);
		await session.destroy("left-behind");
		expect(session.list()).toEqual([]);
		const { vm } = await session.start("blank");
		expect(session.list()).toMatchObject([{ recipe: "blank", guest: { vm }, events: [{ state: "creating" }, { state: "booting" }] }]);
		expect(await session.tail(vm)).toEqual({ text: "", bytes: 0 });
		expect(await session.log(vm, 0)).toMatchObject({ text: "", nextOffset: 0, more: false });
		const controller = new AbortController();
		const waiting = session.log(vm, 1_000_000, 20_000, controller.signal);
		setTimeout(() => controller.abort(), 100);
		await expect(waiting).rejects.toThrow("the guest is unaffected");
		expect(["booting", "running"]).toContain(session.guest(vm).state);
		await session.close();
		expect(() => session.guest(vm)).toThrow("no guest");
		expect(runs()).toEqual([]);
	}, 30_000);
});

if (!existsSync(REAL)) console.warn(`guest-session.test.ts: skipping real-helper tests: ${REAL} is missing (run scripts/build-vmd.zsh)`);
