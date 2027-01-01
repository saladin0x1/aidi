// A stand-in for aidi-vmd that misbehaves on request, for client tests.
// Usage: node fake-vmd.mjs <mode>. It answers vmd.hello and vmd.capabilities.
import { createInterface } from "node:readline";

const mode = process.argv[2] ?? "ok";

const capabilities = {
	protocol: "aidi-vmd/1",
	helper: { version: "0.1.0", commit: "abc1234" },
	host: { arch: "x86_64", translated: false, model: "Fake1,1", macos: "15.7.7", cpuCount: 8, memoryBytes: 17179869184 },
	virtualization: { supported: true, entitled: true, maxCPUs: 64, minMemoryBytes: 4194304, maxMemoryBytes: 17179869184 },
	features: {
		linuxGuests: true,
		efiBoot: true,
		vsock: true,
		fileHandleNetwork: true,
		macOSGuests: false,
		saveRestore: false,
		rosetta: "not-supported",
		nestedVirtualization: false,
	},
};

function send(message) {
	process.stdout.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
}

if (mode === "exit-at-start") {
	process.stderr.write("fake-vmd: refusing to start\n");
	process.exit(3);
}

// A deterministic adversarial stream for the client's JSON-RPC reader (B12): either random bytes or a
// random-shaped JSON object, chosen by the seed in the mode (`fuzz:<seed>`), so the line framing, the
// JSON parse, and the response validation all meet hostile input. The client must reject with a
// VmdError, never crash or hang.
function fuzz() {
	let seed = (Number(mode.slice(5)) || 1) >>> 0;
	const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0);
	if (rand() % 3 === 0) {
		const out = Buffer.alloc(rand() % 2048);
		for (let i = 0; i < out.length; i++) out[i] = rand() & 0xff;
		process.stdout.write(out);
		process.stdout.write("\n");
		return;
	}
	const obj = {};
	const values = ["2.0", 1, "x", null, [], {}, true, "vm.event", 2.5];
	for (const key of ["jsonrpc", "id", "method", "params", "result", "error"]) {
		if (rand() % 2 === 0) obj[key] = values[rand() % values.length];
	}
	process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
	const request = JSON.parse(line);
	const reply = (result) => send({ jsonrpc: "2.0", id: request.id, result });
	if (request.method === "vmd.hello") {
		if (mode.startsWith("fuzz:")) return fuzz();
		if (mode === "silent") return;
		if (mode === "garbage") return send("this is not json");
		if (mode === "wrong-protocol") return reply({ protocol: "aidi-vmd/2", version: "9", commit: "x" });
		if (mode === "wrong-id") return send({ jsonrpc: "2.0", id: request.id + 100, result: {} });
		if (mode === "both") return send({ jsonrpc: "2.0", id: request.id, result: {}, error: { code: 1, message: "x" } });
		if (mode === "huge") return process.stdout.write("x".repeat(4096));
		if (mode === "split") {
			// One valid reply delivered in three writes.
			const text = JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocol: "aidi-vmd/1", version: "0.1.0", commit: "abc1234" } });
			process.stdout.write(text.slice(0, 10));
			setTimeout(() => process.stdout.write(text.slice(10, 30)), 20);
			setTimeout(() => process.stdout.write(`${text.slice(30)}\n`), 40);
			return;
		}
		return reply({ protocol: "aidi-vmd/1", version: "0.1.0", commit: "abc1234" });
	}
	if (request.method === "vmd.capabilities") {
		if (mode === "bad-caps") return reply({ ...capabilities, host: { ...capabilities.host, cpuCount: "eight" } });
		if (mode === "extra-caps") return reply({ ...capabilities, surprise: true });
		if (mode === "remote-error") {
			return send({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "internal error" } });
		}
		if (mode === "crash") {
			process.stderr.write("fake-vmd: crashed while detecting\n");
			process.exit(1);
		}
		return reply(capabilities);
	}
	send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `unknown method: ${request.method}` } });
});
