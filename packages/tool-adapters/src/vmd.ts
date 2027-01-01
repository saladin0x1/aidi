/**
 * aidi-vmd client: the harness side of the VM helper protocol (ADR 0006).
 *
 * The helper is started as a child process for one session and spoken to with
 * JSON-RPC 2.0, one message per line, over its standard input and output. The
 * contract is `schemas/vmd-protocol/v1.json`; this module never links the
 * helper's code.
 *
 * The helper is Aïdi's own program, but its replies are still parsed as
 * untrusted input: a stale build, a wrong binary, or a bug must surface as a
 * structured error, never as a guessed value. Any protocol violation, timeout,
 * or abort ends the helper, because its state can no longer be known.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";

export const VMD_PROTOCOL = "aidi-vmd/1";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;
/** The helper gives its guests 8 seconds to stop when it shuts down. */
const SHUTDOWN_MS = 12_000;
const STDERR_TAIL_BYTES = 8 * 1024;
const SAFE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

export type VmdErrorStage = "spawn" | "protocol" | "timeout" | "aborted" | "exited" | "remote";

/**
 * Whether the same call might succeed if tried again, by stage. Conservative: a failure is called
 * recoverable only when retrying is a sensible next step without the caller changing anything.
 * - `timeout`/`aborted`: the work never completed; the caller may retry.
 * - `exited`: the helper child died; the harness can respawn it and retry.
 * - `spawn`: the helper could not start (missing, unsigned, wrong path); needs a fix first.
 * - `protocol`: a malformed or unexpected message; a bug or version skew, not a transient fault.
 * - `remote`: an error the helper reported about the operation itself; assume the operation will
 *   fail again unless a caller that knows better passes `recoverable` explicitly.
 */
const RECOVERABLE_BY_STAGE: Record<VmdErrorStage, boolean> = {
	spawn: false,
	protocol: false,
	timeout: true,
	aborted: true,
	exited: true,
	remote: false,
};

export class VmdError extends Error {
	readonly stage: VmdErrorStage;
	/** Whether retrying the same call might succeed; defaults by stage, overridable per error. */
	readonly recoverable: boolean;
	/** JSON-RPC error code, for stage "remote". */
	readonly code?: number;
	/** Last bytes the helper wrote to standard error, when any. */
	readonly stderr?: string;

	constructor(
		stage: VmdErrorStage,
		message: string,
		details: { code?: number; stderr?: string; recoverable?: boolean } = {},
	) {
		super(message);
		this.name = "VmdError";
		this.stage = stage;
		this.recoverable = details.recoverable ?? RECOVERABLE_BY_STAGE[stage];
		if (details.code !== undefined) this.code = details.code;
		if (details.stderr) this.stderr = details.stderr;
	}
}

export interface VmdHelperInfo {
	readonly protocol: string;
	readonly version: string;
	/** `git describe --always --dirty` at build time. */
	readonly commit: string;
}

export interface VmdCapabilities {
	readonly protocol: string;
	readonly helper: { readonly version: string; readonly commit: string };
	readonly host: {
		readonly arch: "arm64" | "x86_64";
		readonly translated: boolean;
		readonly model: string;
		readonly macos: string;
		readonly cpuCount: number;
		readonly memoryBytes: number;
	};
	readonly virtualization: {
		readonly supported: boolean;
		readonly entitled: boolean;
		readonly maxCPUs: number;
		readonly minMemoryBytes: number;
		readonly maxMemoryBytes: number;
	};
	readonly features: {
		readonly linuxGuests: boolean;
		readonly efiBoot: boolean;
		readonly vsock: boolean;
		readonly fileHandleNetwork: boolean;
		readonly macOSGuests: boolean;
		readonly saveRestore: boolean;
		readonly rosetta: "installed" | "not-installed" | "not-supported";
		readonly nestedVirtualization: boolean;
	};
}

const GUEST_STATES = ["creating", "booting", "running", "stopping", "stopped", "failed", "orphaned"] as const;

export interface VmdGuest {
	readonly vm: string;
	/** SHA-256 of the golden disk; null for an orphaned guest. */
	readonly image: string | null;
	/** "running" means the virtual CPUs run, not that the guest finished booting. */
	readonly state: (typeof GUEST_STATES)[number];
	readonly reason: string | null;
	/** Host path of the guest's console output, which is hostile data. */
	readonly serialLog: string | null;
	readonly serialBytes: number;
	readonly serialTruncated: boolean;
}

export type VmdOperation = "vm.start" | "vm.show" | "vm.stop" | "vm.destroy";

export interface VmdStartOptions {
	/** Extra arguments; only tests use this, to run a stand-in helper. */
	readonly args?: readonly string[];
	/** Replaces `~/.aidi` as the home of images/ and runs/; used by tests. */
	readonly homeDir?: string;
	/** Called for every guest state change, in order. */
	readonly onGuest?: (guest: VmdGuest) => void;
	/** Per-request timeout, including the handshake. */
	readonly timeoutMs?: number;
	/** Longest accepted reply line. */
	readonly maxLineBytes?: number;
	readonly signal?: AbortSignal;
}

export interface VmdRequestOptions {
	readonly timeoutMs?: number;
	readonly signal?: AbortSignal;
}

export type VmdExit = { readonly code: number | null; readonly signal: NodeJS.Signals | null };

export interface VmdClient {
	/** What the helper reported in the handshake. */
	readonly helper: VmdHelperInfo;
	capabilities(options?: VmdRequestOptions): Promise<VmdCapabilities>;
	/** Clones the golden disk with this SHA-256 for a new guest. `vm.show` works only for a guest with a `screen`. */
	createGuest(vm: string, image: string, purpose: "run" | "prepare", screen?: boolean, options?: VmdRequestOptions): Promise<VmdGuest>;
	/** Starting and stopping only begin here; `onGuest` reports the outcome. */
	operateGuest(method: VmdOperation, vm: string, options?: VmdRequestOptions): Promise<VmdGuest>;
	/** This session's guests and any orphaned run folders. */
	guests(options?: VmdRequestOptions): Promise<VmdGuest[]>;
	/** Closes the helper's input, on which it removes its guests and exits; kills it after 12 seconds. */
	close(): Promise<VmdExit>;
}

// ---------------------------------------------------------------- validation

type Fields = Readonly<Record<string, unknown>>;

function object(value: unknown, where: string, keys: readonly string[]): Fields {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new VmdError("protocol", `${where} is not an object`);
	}
	const fields = value as Fields;
	const extra = Object.keys(fields).find((key) => !keys.includes(key));
	if (extra !== undefined) throw new VmdError("protocol", `${where} has unexpected member ${JSON.stringify(extra)}`);
	const missing = keys.find((key) => !(key in fields));
	if (missing !== undefined) throw new VmdError("protocol", `${where} is missing ${missing}`);
	return fields;
}

function string(fields: Fields, key: string, where: string): string {
	const value = fields[key];
	if (typeof value !== "string") throw new VmdError("protocol", `${where}.${key} is not a string`);
	return value;
}

function boolean(fields: Fields, key: string, where: string): boolean {
	const value = fields[key];
	if (typeof value !== "boolean") throw new VmdError("protocol", `${where}.${key} is not a boolean`);
	return value;
}

function count(fields: Fields, key: string, where: string): number {
	const value = fields[key];
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new VmdError("protocol", `${where}.${key} is not a non-negative integer`);
	}
	return value;
}

function oneOf<T extends string>(fields: Fields, key: string, where: string, allowed: readonly T[]): T {
	const value = fields[key];
	if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
		throw new VmdError("protocol", `${where}.${key} is not one of ${allowed.join(", ")}`);
	}
	return value as T;
}

function protocolOf(fields: Fields, where: string): string {
	const value = string(fields, "protocol", where);
	if (value !== VMD_PROTOCOL) throw new VmdError("protocol", `helper speaks ${value}, not ${VMD_PROTOCOL}`);
	return value;
}

/** Validates a `vmd.hello` result. Exported for tests. */
export function parseHelperInfo(value: unknown): VmdHelperInfo {
	const fields = object(value, "hello", ["protocol", "version", "commit"]);
	return {
		protocol: protocolOf(fields, "hello"),
		version: string(fields, "version", "hello"),
		commit: string(fields, "commit", "hello"),
	};
}

/** Validates a `vmd.capabilities` result against schema v1. Exported for tests. */
export function parseCapabilities(value: unknown): VmdCapabilities {
	const root = object(value, "capabilities", ["protocol", "helper", "host", "virtualization", "features"]);
	const helper = object(root.helper, "helper", ["version", "commit"]);
	const host = object(root.host, "host", ["arch", "translated", "model", "macos", "cpuCount", "memoryBytes"]);
	const vz = object(root.virtualization, "virtualization", [
		"supported",
		"entitled",
		"maxCPUs",
		"minMemoryBytes",
		"maxMemoryBytes",
	]);
	const features = object(root.features, "features", [
		"linuxGuests",
		"efiBoot",
		"vsock",
		"fileHandleNetwork",
		"macOSGuests",
		"saveRestore",
		"rosetta",
		"nestedVirtualization",
	]);
	return {
		protocol: protocolOf(root, "capabilities"),
		helper: { version: string(helper, "version", "helper"), commit: string(helper, "commit", "helper") },
		host: {
			arch: oneOf(host, "arch", "host", ["arm64", "x86_64"] as const),
			translated: boolean(host, "translated", "host"),
			model: string(host, "model", "host"),
			macos: string(host, "macos", "host"),
			cpuCount: count(host, "cpuCount", "host"),
			memoryBytes: count(host, "memoryBytes", "host"),
		},
		virtualization: {
			supported: boolean(vz, "supported", "virtualization"),
			entitled: boolean(vz, "entitled", "virtualization"),
			maxCPUs: count(vz, "maxCPUs", "virtualization"),
			minMemoryBytes: count(vz, "minMemoryBytes", "virtualization"),
			maxMemoryBytes: count(vz, "maxMemoryBytes", "virtualization"),
		},
		features: {
			linuxGuests: boolean(features, "linuxGuests", "features"),
			efiBoot: boolean(features, "efiBoot", "features"),
			vsock: boolean(features, "vsock", "features"),
			fileHandleNetwork: boolean(features, "fileHandleNetwork", "features"),
			macOSGuests: boolean(features, "macOSGuests", "features"),
			saveRestore: boolean(features, "saveRestore", "features"),
			rosetta: oneOf(features, "rosetta", "features", ["installed", "not-installed", "not-supported"] as const),
			nestedVirtualization: boolean(features, "nestedVirtualization", "features"),
		},
	};
}

function nullableString(fields: Fields, key: string, where: string): string | null {
	return fields[key] === null ? null : string(fields, key, where);
}

/** Validates one guest report against schema v1. Exported for tests. */
export function parseGuest(value: unknown): VmdGuest {
	const fields = object(value, "guest", ["vm", "image", "state", "reason", "serialLog", "serialBytes", "serialTruncated"]);
	return {
		vm: string(fields, "vm", "guest"),
		image: nullableString(fields, "image", "guest"),
		state: oneOf(fields, "state", "guest", GUEST_STATES),
		reason: nullableString(fields, "reason", "guest"),
		serialLog: nullableString(fields, "serialLog", "guest"),
		serialBytes: count(fields, "serialBytes", "guest"),
		serialTruncated: boolean(fields, "serialTruncated", "guest"),
	};
}

// ------------------------------------------------------------------ process

interface Pending {
	readonly resolve: (result: unknown) => void;
	readonly reject: (error: VmdError) => void;
}

/**
 * Starts the helper and completes the handshake. The returned client is ready
 * for requests; on any failure the helper has already been stopped.
 */
export async function startVmd(helperPath: string, options: VmdStartOptions = {}): Promise<VmdClient> {
	if (!isAbsolute(helperPath)) throw new VmdError("spawn", `helper path must be absolute: ${helperPath}`);
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;

	// The helper needs no environment: no credentials, no inherited variables.
	const child: ChildProcessWithoutNullStreams = spawn(helperPath, [...(options.args ?? [])], {
		stdio: ["pipe", "pipe", "pipe"],
		env: { PATH: SAFE_PATH, LANG: "en_US.UTF-8", ...(options.homeDir ? { AIDI_VMD_HOME: options.homeDir } : {}) },
	});

	const pending = new Map<number, Pending>();
	let nextId = 1;
	let lastSeq = 0;
	let failure: VmdError | undefined;
	let exit: VmdExit | undefined;
	let stderrTail = Buffer.alloc(0);
	let buffered: Buffer[] = [];
	let bufferedBytes = 0;

	let markExited: (result: VmdExit) => void = () => {};
	const exited = new Promise<VmdExit>((resolveExit) => {
		markExited = resolveExit;
	});
	child.on("close", (code, signal) => {
		exit = { code, signal };
		fail(new VmdError("exited", `helper exited (code ${code ?? "none"}, signal ${signal ?? "none"})`));
		markExited(exit);
	});

	function stderrText(): string | undefined {
		const text = stderrTail.toString("utf8").trim();
		return text.length > 0 ? text : undefined;
	}

	/** Records the first failure, rejects every waiting request, and stops the helper. */
	function fail(error: VmdError): void {
		if (failure === undefined) {
			const stderr = stderrText();
			failure = stderr && !error.stderr ? new VmdError(error.stage, error.message, { code: error.code, stderr }) : error;
		}
		for (const waiter of pending.values()) waiter.reject(failure);
		pending.clear();
		if (exit === undefined) stop();
	}

	/** SIGTERM lets the helper remove its guests; a helper that hangs is killed. */
	function stop(): void {
		child.kill("SIGTERM");
		setTimeout(() => {
			if (exit === undefined) child.kill("SIGKILL");
		}, SHUTDOWN_MS).unref();
	}

	child.on("error", (error) => {
		fail(new VmdError("spawn", `could not start helper: ${error.message}`));
		// A process that never started may not emit "close"; nothing is left to wait for.
		if (child.pid === undefined && exit === undefined) {
			exit = { code: null, signal: null };
			markExited(exit);
		}
	});
	child.stdin.on("error", () => {
		// The helper may exit before reading; the close handler reports it.
	});
	child.stderr.on("data", (chunk: Buffer) => {
		stderrTail = Buffer.concat([stderrTail, chunk]);
		if (stderrTail.length > STDERR_TAIL_BYTES) stderrTail = stderrTail.subarray(-STDERR_TAIL_BYTES);
	});
	child.stdout.on("data", (chunk: Buffer) => {
		let start = 0;
		let newline = chunk.indexOf(0x0a, start);
		while (newline !== -1) {
			const piece = chunk.subarray(start, newline);
			if (bufferedBytes + piece.length > maxLineBytes) {
				return fail(new VmdError("protocol", `helper reply exceeds ${maxLineBytes} bytes`));
			}
			const line = Buffer.concat([...buffered, piece]).toString("utf8");
			buffered = [];
			bufferedBytes = 0;
			receive(line);
			if (failure) return;
			start = newline + 1;
			newline = chunk.indexOf(0x0a, start);
		}
		const rest = chunk.subarray(start);
		bufferedBytes += rest.length;
		if (bufferedBytes > maxLineBytes) return fail(new VmdError("protocol", `helper reply exceeds ${maxLineBytes} bytes`));
		if (rest.length > 0) buffered.push(rest);
	});

	function receive(line: string): void {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			return fail(new VmdError("protocol", "helper wrote a line that is not JSON"));
		}
		if (typeof message !== "object" || message === null || Array.isArray(message)) {
			return fail(new VmdError("protocol", "helper message is not an object"));
		}
		const fields = message as Fields;
		const keys = Object.keys(fields).sort().join(",");
		if (fields.jsonrpc === "2.0" && fields.method === "vm.event" && keys === "jsonrpc,method,params") {
			return receiveEvent(fields.params);
		}
		if (fields.jsonrpc !== "2.0" || (keys !== "id,jsonrpc,result" && keys !== "error,id,jsonrpc")) {
			return fail(new VmdError("protocol", "helper message is not a JSON-RPC 2.0 response"));
		}
		const id = fields.id;
		const waiter = typeof id === "number" ? pending.get(id) : undefined;
		if (waiter === undefined || typeof id !== "number") {
			// Includes id null: the helper could not read a request this client wrote.
			const error = errorOf(fields);
			const detail = error ? `: ${error.message}` : "";
			return fail(new VmdError("protocol", `helper answered a request that was not pending${detail}`));
		}
		pending.delete(id);
		if ("result" in fields) return waiter.resolve(fields.result);
		const error = errorOf(fields);
		if (error === undefined) return fail(new VmdError("protocol", "helper error reply is malformed"));
		waiter.reject(new VmdError("remote", error.message, { code: error.code }));
	}

	function receiveEvent(value: unknown): void {
		let guest: VmdGuest;
		try {
			const params = object(value, "event", ["seq", "guest"]);
			if (count(params, "seq", "event") !== lastSeq + 1) throw new VmdError("protocol", "helper skipped a guest event");
			guest = parseGuest(params.guest);
		} catch (error) {
			return fail(error instanceof VmdError ? error : new VmdError("protocol", String(error)));
		}
		lastSeq += 1;
		options.onGuest?.(guest);
	}

	function errorOf(fields: Fields): { code: number; message: string } | undefined {
		const error = fields.error;
		if (typeof error !== "object" || error === null) return undefined;
		const { code, message } = error as Fields;
		if (!Number.isInteger(code) || typeof message !== "string") return undefined;
		return { code: code as number, message };
	}

	function request(method: string, params: Fields | undefined, requestOptions: VmdRequestOptions): Promise<unknown> {
		if (failure) return Promise.reject(failure);
		const id = nextId++;
		const limit = requestOptions.timeoutMs ?? timeoutMs;
		const signal = requestOptions.signal ?? options.signal;
		return new Promise<unknown>((resolveRequest, rejectRequest) => {
			const timer = setTimeout(() => fail(new VmdError("timeout", `${method} timed out after ${limit} ms`)), limit);
			const onAbort = () => fail(new VmdError("aborted", `${method} was aborted`));
			const settle = () => {
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
			};
			pending.set(id, {
				resolve: (result) => {
					settle();
					resolveRequest(result);
				},
				reject: (error) => {
					settle();
					rejectRequest(error);
				},
			});
			if (signal?.aborted) return onAbort();
			signal?.addEventListener("abort", onAbort, { once: true });
			const message = params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params };
			child.stdin.write(`${JSON.stringify(message)}\n`);
		});
	}

	let helper: VmdHelperInfo;
	try {
		helper = parseHelperInfo(await request("vmd.hello", { protocol: VMD_PROTOCOL }, {}));
	} catch (error) {
		const reason = error instanceof VmdError ? error : new VmdError("protocol", String(error));
		fail(reason);
		await exited;
		throw failure ?? reason;
	}

	/** Sends a request and validates its result; an invalid result ends the helper. */
	async function call<T>(method: string, params: Fields | undefined, requestOptions: VmdRequestOptions, parse: (result: unknown) => T): Promise<T> {
		const result = await request(method, params, requestOptions);
		try {
			return parse(result);
		} catch (error) {
			const reason = error instanceof VmdError ? error : new VmdError("protocol", String(error));
			fail(reason);
			throw reason;
		}
	}

	function operate(method: string, params: Fields, requestOptions: VmdRequestOptions): Promise<VmdGuest> {
		const operation = randomUUID();
		return call(method, { operation, ...params }, requestOptions, (result) => {
			const receipt = object(result, "receipt", ["operation", "guest"]);
			if (receipt.operation !== operation) throw new VmdError("protocol", "helper answered with another operation's receipt");
			return parseGuest(receipt.guest);
		});
	}

	return {
		helper,
		capabilities: (requestOptions = {}) => call("vmd.capabilities", undefined, requestOptions, parseCapabilities),
		createGuest: (vm, image, purpose, screen = false, requestOptions = {}) =>
			operate("vm.create", { vm, image, purpose, screen }, requestOptions),
		operateGuest: (method, vm, requestOptions = {}) => operate(method, { vm }, requestOptions),
		guests: (requestOptions = {}) =>
			call("vm.status", undefined, requestOptions, (result) => {
				const status = object(result, "status", ["lastSeq", "guests"]);
				if (!Array.isArray(status.guests)) throw new VmdError("protocol", "status.guests is not an array");
				return status.guests.map(parseGuest);
			}),
		async close() {
			if (exit) return exit;
			child.stdin.end();
			const timer = setTimeout(() => {
				if (exit === undefined) child.kill("SIGKILL");
			}, SHUTDOWN_MS);
			const result = await exited;
			clearTimeout(timer);
			return result;
		},
	};
}
