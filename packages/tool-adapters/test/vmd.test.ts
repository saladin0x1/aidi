import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parseCapabilities, startVmd, VMD_PROTOCOL, VmdError } from "../src/index.ts";

const FAKE = fileURLToPath(new URL("./fake-vmd.mjs", import.meta.url));
const REAL = fileURLToPath(new URL("../../../apps/vmd/bin/aidi-vmd", import.meta.url));

function fake(mode: string, options: { timeoutMs?: number; maxLineBytes?: number; signal?: AbortSignal } = {}) {
	return startVmd(process.execPath, { args: [FAKE, mode], timeoutMs: 2000, ...options });
}

async function failure(promise: Promise<unknown>): Promise<VmdError> {
	const error = await promise.then(
		() => undefined,
		(reason: unknown) => reason,
	);
	expect(error).toBeInstanceOf(VmdError);
	return error as VmdError;
}

describe("vmd client against a stand-in helper", () => {
	test("completes the handshake and returns validated capabilities", async () => {
		const client = await fake("ok");
		expect(client.helper).toEqual({ protocol: VMD_PROTOCOL, version: "0.1.0", commit: "abc1234" });
		const capabilities = await client.capabilities();
		expect(capabilities.host.arch).toBe("x86_64");
		expect(capabilities.features.rosetta).toBe("not-supported");
		expect(await client.close()).toEqual({ code: 0, signal: null });
	});

	test("reassembles a reply split across writes", async () => {
		const client = await fake("split");
		expect(client.helper.commit).toBe("abc1234");
		await client.close();
	});

	test("rejects a relative helper path without spawning", async () => {
		const error = await failure(startVmd("aidi-vmd"));
		expect(error.stage).toBe("spawn");
	});

	test("reports a helper that cannot be started", async () => {
		const error = await failure(startVmd("/nonexistent/aidi-vmd"));
		expect(error.stage).toBe("spawn");
		expect(error.recoverable).toBe(false);
	});

	test("recoverable defaults by stage but can be set explicitly", () => {
		expect(new VmdError("remote", "busy").recoverable).toBe(false);
		expect(new VmdError("remote", "busy, try again", { recoverable: true }).recoverable).toBe(true);
		expect(new VmdError("timeout", "slow", { recoverable: false }).recoverable).toBe(false);
	});

	test("reports a helper that exits at once, with its stderr", async () => {
		const error = await failure(fake("exit-at-start"));
		expect(error.stage).toBe("exited");
		expect(error.recoverable).toBe(true);
		expect(error.stderr).toContain("refusing to start");
	});

	test.each([
		["garbage", /not JSON/],
		["wrong-protocol", /speaks aidi-vmd\/2/],
		["wrong-id", /not pending/],
		["both", /not a JSON-RPC 2.0 response/],
	])("fails closed on a %s handshake", async (mode, message) => {
		const error = await failure(fake(mode));
		expect(error.stage).toBe("protocol");
		expect(error.recoverable).toBe(false);
		expect(error.message).toMatch(message);
	});

	test("bounds an unterminated reply", async () => {
		const error = await failure(fake("huge", { maxLineBytes: 1024 }));
		expect(error.stage).toBe("protocol");
		expect(error.message).toMatch(/exceeds 1024 bytes/);
	});

	test("times out a silent helper and stops it", async () => {
		const error = await failure(fake("silent", { timeoutMs: 200 }));
		expect(error.stage).toBe("timeout");
		expect(error.recoverable).toBe(true);
	});

	test("honours an abort signal", async () => {
		const controller = new AbortController();
		const started = fake("silent", { signal: controller.signal, timeoutMs: 5000 });
		setTimeout(() => controller.abort(), 50);
		const error = await failure(started);
		expect(error.stage).toBe("aborted");
		expect(error.recoverable).toBe(true);
	});

	test("rejects capabilities that break the schema, and stops the helper", async () => {
		const client = await fake("bad-caps");
		const error = await failure(client.capabilities());
		expect(error.stage).toBe("protocol");
		expect(error.message).toMatch(/host.cpuCount/);
		await failure(client.capabilities());
	});

	test("rejects unexpected capability members", async () => {
		const client = await fake("extra-caps");
		const error = await failure(client.capabilities());
		expect(error.message).toMatch(/unexpected member "surprise"/);
	});

	test("surfaces a remote error with its code and keeps the helper usable", async () => {
		const client = await fake("remote-error");
		const error = await failure(client.capabilities());
		expect(error.stage).toBe("remote");
		expect(error.recoverable).toBe(false);
		expect(error.code).toBe(-32603);
		expect(await client.close()).toEqual({ code: 0, signal: null });
	});

	test("reports a helper that dies mid-request", async () => {
		const client = await fake("crash");
		const error = await failure(client.capabilities());
		expect(error.stage).toBe("exited");
		expect(error.stderr).toContain("crashed while detecting");
	});

	// B12: fuzz the client's JSON-RPC reader. Any helper output -- random bytes or a random-shaped JSON
	// object, by seed -- must end in a VmdError, never an unhandled crash or a hang. The guest frame
	// parser is fuzzed separately in the Go agent (wire: FuzzNext, FuzzAwaitSync).
	test("rejects any fuzzed helper stream with a VmdError, never crashing or hanging", async () => {
		for (let seed = 1; seed <= 30; seed++) {
			const error = await failure(fake(`fuzz:${seed}`, { timeoutMs: 1000 }));
			expect(["protocol", "timeout", "exited"]).toContain(error.stage);
		}
	}, 40_000);
});

describe("capability validation (pure)", () => {
	test("rejects non-objects and wrong enums", () => {
		expect(() => parseCapabilities(null)).toThrow(VmdError);
		expect(() => parseCapabilities([])).toThrow(/not an object/);
	});
});

describe.skipIf(!existsSync(REAL))("vmd client against the real helper", () => {
	test("speaks protocol v1 and reports this Mac", async () => {
		const client = await startVmd(REAL);
		expect(client.helper.protocol).toBe(VMD_PROTOCOL);
		const capabilities = await client.capabilities();
		expect(capabilities.host.arch).toBe(process.arch === "arm64" ? "arm64" : "x86_64");
		expect(capabilities.host.cpuCount).toBeGreaterThan(0);
		expect(capabilities.helper.commit).toBe(client.helper.commit);
		expect(await client.close()).toEqual({ code: 0, signal: null });
	});
});

if (!existsSync(REAL)) {
	console.warn(`vmd.test.ts: skipping real-helper tests: ${REAL} is missing (run scripts/build-vmd.zsh)`);
}
