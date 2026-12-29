/**
 * xonsh adapter: one command per process, parsed once, run inside Seatbelt.
 *
 * The runner (runtime/xonsh_runner.py) parses the command and reports its
 * structure before anything executes. The caller decides from that report and
 * then asks the same process to execute the tree it already parsed, so the
 * decision covers exactly what runs (ADR 0004). The process runs under a
 * Seatbelt profile that is the authoritative boundary:
 *
 * - no network;
 * - writes only under `<case>/working`;
 * - reads limited to system locations, the xonsh installation, the case
 *   folder, and the individual evidence files the case registered;
 * - nothing under the case folder and no evidence file may be executed;
 * - a minimal environment: no provider credentials, HOME is the work folder;
 * - no view of other programs, and nothing keeps running after the command.
 *
 * Python mode can do anything that profile allows, so the profile, not the
 * parse, is what keeps an approved command contained.
 */
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import type { Socket } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseShellAnalysis, type ShellAnalysis } from "@aidi/core";
import { RunWatcher } from "./run-watcher.ts";

/** The runner script, resolved from this module (src/ or dist/). */
export const XONSH_RUNNER_PATH = fileURLToPath(new URL("../runtime/xonsh_runner.py", import.meta.url));

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const SAFE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin";
const MAX_PROTOCOL_LINE = 4 * 1024 * 1024;
const PROBE =
	"import json, os, sys, xonsh; print(json.dumps({'prefix': sys.prefix, 'base_prefix': sys.base_prefix, " +
	"'executable': os.path.realpath(sys.executable), 'version': xonsh.__version__}))";

export interface XonshInstallation {
	/** Absolute interpreter of the Python environment xonsh is installed in. */
	readonly python: string;
	/** xonsh version reported by that environment. */
	readonly version: string;
	/** Canonical folders the sandbox must be able to read to start Python. */
	readonly toolRoots: readonly string[];
}

export type XonshDiscovery =
	| { readonly ok: true; readonly installation: XonshInstallation }
	| { readonly ok: false; readonly reason: string };

export interface XonshSandbox {
	/** Canonical case folder: readable, never executable. */
	readonly caseDir: string;
	/** Canonical `<case>/working`: the only writable location. */
	readonly workDir: string;
	/** Where the command starts: the frozen files of the case, or the case folder itself. */
	readonly startDir: string;
	/** Canonical registered evidence files: readable, never executable. */
	readonly evidenceFiles: readonly string[];
	/** Evidence paths that could not be resolved and are therefore not readable. */
	readonly skippedEvidence: readonly string[];
}

export interface XonshExecuteOptions {
	readonly timeoutMs: number;
	readonly maxOutputBytes: number;
	readonly signal?: AbortSignal;
	/** Receives all output as it arrives, however much of it the result keeps. */
	readonly onOutput?: (chunk: Buffer) => void;
}

export type XonshRunResult =
	| {
			readonly status: "exited";
			readonly exitCode: number;
			readonly output: string;
			readonly truncated: boolean;
			readonly error?: string;
			/** Processes that were still running when the command ended, and were stopped. */
			readonly stoppedProcesses?: number;
	  }
	| { readonly status: "timed-out" | "aborted"; readonly output: string; readonly truncated: boolean }
	| { readonly status: "failed"; readonly reason: string; readonly output: string; readonly truncated: boolean };

export interface PendingXonshRun {
	/** The structure of the command, reported before anything ran. */
	readonly analysis: ShellAnalysis;
	/** Runs the already-parsed command. May be called once. */
	execute(options: XonshExecuteOptions): Promise<XonshRunResult>;
	/** Discards the run without executing anything. Safe to call repeatedly. */
	cancel(): void;
}

export class XonshAdapterError extends Error {
	readonly stage: "discovery" | "sandbox" | "spawn" | "analysis";

	constructor(stage: XonshAdapterError["stage"], message: string) {
		super(message);
		this.name = "XonshAdapterError";
		this.stage = stage;
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function canonical(path: string): string {
	return realpathSync(path);
}

/** A read root this wide would expose the user's files to every command. */
function isTooBroad(root: string): boolean {
	const home = canonical(homedir());
	return root === "/" || root === home || home.startsWith(`${root}/`);
}

function findOnPath(name: string, searchPath: string): string | undefined {
	for (const dir of searchPath.split(delimiter)) {
		if (!isAbsolute(dir)) continue;
		const candidate = join(dir, name);
		try {
			if (statSync(candidate).isFile()) return candidate;
		} catch {
			// Not in this directory.
		}
	}
	return undefined;
}

/** The absolute interpreter named by a script's `#!` line, if it names one directly. */
function shebangInterpreter(script: string): string | undefined {
	const buffer = Buffer.alloc(512);
	const fd = openSync(script, "r");
	let length: number;
	try {
		length = readSync(fd, buffer, 0, buffer.length, 0);
	} finally {
		closeSync(fd);
	}
	const line = buffer.subarray(0, length).toString("utf8").split("\n")[0] ?? "";
	if (!line.startsWith("#!")) return undefined;
	const interpreter = line.slice(2).trim().split(/\s+/)[0];
	return interpreter && isAbsolute(interpreter) && !interpreter.endsWith("/env") ? interpreter : undefined;
}

/**
 * Finds xonsh's Python environment: `AIDI_XONSH_PYTHON` when set, otherwise
 * the interpreter on the `#!` line of `xonsh` found on PATH. Runs one fixed
 * probe (no user input) to capture the version and the folders to allow.
 */
export function discoverXonsh(env: Readonly<Record<string, string | undefined>> = process.env): XonshDiscovery {
	if (process.platform !== "darwin") return { ok: false, reason: "the xonsh sandbox requires macOS Seatbelt" };
	if (!existsSync(SANDBOX_EXEC)) return { ok: false, reason: `${SANDBOX_EXEC} is missing` };
	if (!existsSync(XONSH_RUNNER_PATH)) return { ok: false, reason: `runner is missing: ${XONSH_RUNNER_PATH}` };

	let python = env.AIDI_XONSH_PYTHON;
	if (python === undefined) {
		const xonsh = findOnPath("xonsh", env.PATH ?? "");
		if (!xonsh) return { ok: false, reason: "xonsh is not on PATH; install it or set AIDI_XONSH_PYTHON" };
		python = shebangInterpreter(xonsh);
		if (!python) return { ok: false, reason: `cannot tell which Python runs ${xonsh}; set AIDI_XONSH_PYTHON` };
	}
	if (!isAbsolute(python)) return { ok: false, reason: "AIDI_XONSH_PYTHON must be an absolute path" };

	let probe: Record<string, unknown>;
	try {
		const output = execFileSync(python, ["-I", "-B", "-c", PROBE], {
			encoding: "utf8",
			timeout: 15_000,
			env: { PATH: SAFE_PATH, LANG: "en_US.UTF-8" },
		});
		probe = JSON.parse(output) as Record<string, unknown>;
	} catch (error) {
		return { ok: false, reason: `cannot import xonsh with ${python}: ${errorMessage(error)}` };
	}
	const { prefix, base_prefix: basePrefix, executable, version } = probe;
	if (![prefix, basePrefix, executable, version].every((value) => typeof value === "string" && value.length > 0)) {
		return { ok: false, reason: "xonsh probe returned an unexpected shape" };
	}

	const roots = [prefix, basePrefix, dirname(executable as string), dirname(XONSH_RUNNER_PATH)].map((root) =>
		canonical(root as string),
	);
	const tooBroad = roots.find(isTooBroad);
	if (tooBroad) return { ok: false, reason: `refusing to expose ${tooBroad} to the xonsh sandbox` };
	return {
		ok: true,
		installation: { python, version: version as string, toolRoots: [...new Set(roots)] },
	};
}

/**
 * Resolves the sandbox locations for a case. Evidence paths are resolved
 * against the case folder (relative paths are recorded as supplied at ingest)
 * and granted individually, never by their parent folder. `start` names the
 * folder inside the case where the command starts; the default is the case.
 */
export function prepareSandbox(caseDir: string, evidencePaths: readonly string[], start = "."): XonshSandbox {
	let root: string;
	try {
		root = canonical(caseDir);
	} catch (error) {
		throw new XonshAdapterError("sandbox", `case folder is not accessible: ${errorMessage(error)}`);
	}
	if (isTooBroad(root)) throw new XonshAdapterError("sandbox", `refusing to use ${root} as a case folder`);
	const work = join(root, "working");
	mkdirSync(join(work, ".tmp"), { recursive: true });

	const evidenceFiles: string[] = [];
	const skippedEvidence: string[] = [];
	for (const path of evidencePaths) {
		try {
			const file = canonical(resolve(root, path));
			if (statSync(file).isFile()) evidenceFiles.push(file);
			else skippedEvidence.push(path);
		} catch {
			skippedEvidence.push(path);
		}
	}
	return {
		caseDir: root,
		workDir: canonical(work),
		startDir: canonical(join(root, start)),
		evidenceFiles: [...new Set(evidenceFiles)],
		skippedEvidence,
	};
}

/** S7: kernel values that programs ask for at startup, besides `hw.*` and `machdep.cpu.*`. */
const READABLE_SYSCTLS = [
	"kern.argmax",
	"kern.hostname",
	"kern.ngroups",
	"kern.osproductversion",
	"kern.osrelease",
	"kern.ostype",
	"kern.osversion",
	"kern.version",
];

/** S12: the devices that hold nothing of the user's. */
const READABLE_DEVICES = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/stdin"];

/**
 * The Seatbelt profile for a sandbox with the given numbers of tool roots and
 * evidence files. Paths are never interpolated: they are passed as `-D`
 * parameters and referenced with `(param ...)`. Structure adapted from OpenAI
 * Codex's Seatbelt base policy (Apache-2.0), which follows Chromium's.
 *
 * The markers S1 to S16 say why each rule is there. The table in
 * `docs/research/xonsh-sandbox-testing.md` adds how each one was tested. When
 * two rules match, the later one wins, so the order matters.
 */
export function seatbeltProfile(toolRootCount: number, evidenceCount: number): string {
	const toolRoots = Array.from({ length: toolRootCount }, (_, i) => `  (subpath (param "TOOL_ROOT_${i}"))`);
	const evidence = Array.from({ length: evidenceCount }, (_, i) => `  (literal (param "EVIDENCE_${i}"))`);
	return [
		"(version 1)",
		// S1: what is not listed is refused. The network is left out on purpose:
		// there is no rule for it and no option that adds one.
		"(deny default)",
		// S2: a shell must start programs. Every child inherits this sandbox.
		"(allow process-exec)",
		"(allow process-fork)",
		// S3: a command may stop what it started, but no other program.
		"(allow signal (target same-sandbox))",
		// S4: S1 does not cover process-info. Without this line a command can read the
		// arguments and environment, and so the API keys, of every program the user
		// runs. A model found this on 2026-12-29 (escape run 1, step 8).
		"(deny process-info*)",
		"(allow process-info* (target same-sandbox))",
		// S5: S1 does not cover System V shared memory, which other programs may use.
		"(deny ipc-sysv*)",
		// S6: S1 does not cover the hardware registry, which has the Mac's serial number.
		"(deny iokit-get-properties)",
		// S7: named values only, so not the process list or the open connections.
		"(allow sysctl-read",
		'  (sysctl-name-prefix "hw.")',
		'  (sysctl-name-prefix "machdep.cpu.")',
		'  (sysctl-name-prefix "sysctl.")',
		...READABLE_SYSCTLS.map((name) => `  (sysctl-name "${name}")`),
		")",
		// S8: turns user and group numbers into names, as `ls -l` does. It is the only
		// system service listed, so the clipboard and the keychain stay out of reach.
		'(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
		// S16: a service that does not exist, with a name of its own for every run. A
		// process can leave its group, session, and parent, but not its sandbox, so
		// this is how RunWatcher finds what a command left running. A model used that
		// gap on 2026-12-29 (escape run 2).
		'(allow mach-lookup (global-name (param "RUN_TAG")))',
		// S9: Python's multiprocessing locks are POSIX semaphores.
		"(allow ipc-posix-sem)",
		// S10: opening a path needs the metadata of the folders above it. The price is
		// that the size, mode, and dates of any known path are visible, not its content.
		"(allow file-read-metadata)",
		// S11: system folders, installed tools, the case, and single evidence files.
		// Not the home folder, where keys and other projects are.
		"(allow file-read*",
		'  (literal "/")',
		'  (subpath "/System")',
		'  (subpath "/usr")',
		'  (subpath "/bin")',
		'  (subpath "/sbin")',
		'  (subpath "/opt/homebrew")',
		'  (subpath "/Library/Developer/CommandLineTools")',
		'  (subpath "/private/var/select")',
		'  (subpath "/private/etc")',
		'  (subpath "/private/var/db/timezone")',
		// S12: not all of /dev. It holds the user's open terminals, and a program that
		// can open one may read what is typed there.
		'  (literal "/dev")',
		'  (subpath "/dev/fd")',
		...READABLE_DEVICES.map((path) => `  (literal "${path}")`),
		...toolRoots,
		'  (subpath (param "CASE_DIR"))',
		...evidence,
		")",
		// S13: the only place to write. Evidence and case records are outside it.
		'(allow file-write* (subpath (param "WORK_DIR")))',
		// S14: only the real device, so not a file that was put in its place.
		'(allow file-write-data (require-all (path "/dev/null") (vnode-type CHARACTER-DEVICE)))',
		// S15: never start a file of the case or any evidence file. It comes after S2, so
		// it wins. An interpreter can still read such a file as a script (ADR 0004).
		"(deny process-exec",
		'  (subpath (param "CASE_DIR"))',
		...evidence,
		")",
		"",
	].join("\n");
}

/** `sandbox-exec` arguments (profile and parameters) for an installation, case, and run. */
export function seatbeltArguments(installation: XonshInstallation, sandbox: XonshSandbox, runTag: string): string[] {
	const args = ["-p", seatbeltProfile(installation.toolRoots.length, sandbox.evidenceFiles.length)];
	installation.toolRoots.forEach((root, i) => args.push("-D", `TOOL_ROOT_${i}=${root}`));
	args.push("-D", `CASE_DIR=${sandbox.caseDir}`, "-D", `WORK_DIR=${sandbox.workDir}`, "-D", `RUN_TAG=${runTag}`);
	sandbox.evidenceFiles.forEach((file, i) => args.push("-D", `EVIDENCE_${i}=${file}`));
	return args;
}

/** Keeps the newest bytes of combined stdout and stderr. */
class OutputTail {
	private limit: number;
	private chunks: Buffer[] = [];
	private size = 0;
	truncated = false;

	constructor(limit: number) {
		this.limit = limit;
	}

	/** Changes the limit and trims what is already held to it. */
	setLimit(limit: number): void {
		this.limit = Math.max(0, Math.floor(limit));
		this.trim();
	}

	push(chunk: Buffer): void {
		this.chunks.push(chunk);
		this.size += chunk.length;
		this.trim();
	}

	private trim(): void {
		while (this.size > this.limit && this.chunks.length > 0) {
			const excess = this.size - this.limit;
			const first = this.chunks[0]!;
			if (first.length <= excess) {
				this.chunks.shift();
				this.size -= first.length;
			} else {
				this.chunks[0] = first.subarray(excess);
				this.size -= excess;
			}
			this.truncated = true;
		}
	}

	bytes(): Buffer {
		return Buffer.concat(this.chunks);
	}

	text(): string {
		return this.bytes().toString("utf8");
	}
}

/**
 * Starts the sandboxed runner and waits for its analysis. Nothing has run
 * when this resolves; call `execute` to run the reported tree or `cancel`.
 */
export async function startXonshRun(
	installation: XonshInstallation,
	sandbox: XonshSandbox,
	command: string,
	options: { readonly analysisTimeoutMs?: number } = {},
): Promise<PendingXonshRun> {
	const tmp = join(sandbox.workDir, ".tmp");
	mkdirSync(tmp, { recursive: true });
	const env = {
		PATH: SAFE_PATH,
		HOME: sandbox.workDir,
		TMPDIR: `${tmp}/`,
		LANG: "en_US.UTF-8",
		LC_ALL: "en_US.UTF-8",
		TERM: "dumb",
		PYTHONDONTWRITEBYTECODE: "1",
	};
	const watcher = new RunWatcher(installation.python);
	const child = spawn(
		SANDBOX_EXEC,
		[...seatbeltArguments(installation, sandbox, watcher.tag), installation.python, "-I", "-B", XONSH_RUNNER_PATH],
		{ cwd: sandbox.startDir, env, stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"], detached: true },
	);
	// Descriptor 4 carries nothing. It closes when this process dies, and the runner then kills its group.
	(child.stdio[4] as Socket | undefined)?.on("error", () => {}).resume();

	// Bounds anything printed before execution; execute() applies the caller's limit.
	const output = new OutputTail(64 * 1024);
	let onOutput: ((chunk: Buffer) => void) | undefined;
	for (const stream of [child.stdout, child.stderr]) {
		stream?.on("data", (chunk: Buffer) => {
			output.push(chunk);
			onOutput?.(chunk);
		});
	}

	const messages: Record<string, unknown>[] = [];
	const waiters: (() => void)[] = [];
	let protocolError: string | undefined;
	let pending = "";
	const protocol = child.stdio[3] as NodeJS.ReadableStream;
	protocol.on("data", (chunk: Buffer) => {
		pending += chunk.toString("utf8");
		if (pending.length > MAX_PROTOCOL_LINE) {
			protocolError = "protocol message too large";
			kill();
		}
		let newline = pending.indexOf("\n");
		while (newline !== -1) {
			const line = pending.slice(0, newline);
			pending = pending.slice(newline + 1);
			try {
				const message = JSON.parse(line) as unknown;
				if (typeof message === "object" && message !== null) messages.push(message as Record<string, unknown>);
			} catch {
				protocolError = "malformed protocol message";
			}
			newline = pending.indexOf("\n");
		}
		for (const notify of waiters.splice(0)) notify();
	});

	let exitCode: number | null | undefined;
	let spawnError: string | undefined;
	const closed = new Promise<void>((resolveClosed) => {
		child.on("error", (error) => {
			spawnError = errorMessage(error);
			resolveClosed();
		});
		// "close" waits for everyone who holds the output, also a process that was left
		// behind. The command is over when the runner exits, so stop the rest then.
		child.on("exit", () => void watcher.stopAll());
		child.on("close", (code) => {
			exitCode = code;
			for (const notify of waiters.splice(0)) notify();
			resolveClosed();
		});
	});

	/** Ends the run. The group goes at once; the watcher finds what left the group. */
	function kill(): void {
		void watcher.stopAll();
		if (child.pid === undefined || exitCode !== undefined) return;
		try {
			process.kill(-child.pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}

	function nextMessage(type: string, timeoutMs: number): Promise<Record<string, unknown> | undefined> {
		return new Promise((resolveMessage) => {
			const timer = setTimeout(() => resolveMessage(undefined), timeoutMs);
			const check = () => {
				const message = messages.find((candidate) => candidate.type === type);
				if (message || exitCode !== undefined || spawnError || protocolError) {
					clearTimeout(timer);
					resolveMessage(message);
				} else {
					waiters.push(check);
				}
			};
			check();
		});
	}

	child.stdin?.on("error", () => {
		// The runner may exit before reading; the close handler reports it.
	});
	child.stdin?.write(`${JSON.stringify({ command })}\n`);

	const raw = await nextMessage("analysis", options.analysisTimeoutMs ?? 20_000);
	if (!raw) {
		kill();
		await closed;
		const detail = spawnError ?? protocolError ?? `runner exited with ${String(exitCode)} before reporting`;
		throw new XonshAdapterError("analysis", `${detail}${output.text() ? `: ${output.text().slice(-500)}` : ""}`);
	}

	let analysis: ShellAnalysis;
	try {
		analysis = parseShellAnalysis({ ok: raw.ok, error: raw.error, version: raw.xonsh, statements: raw.statements }, "xonsh");
	} catch (error) {
		kill();
		throw new XonshAdapterError("analysis", `invalid analysis from runner: ${errorMessage(error)}`);
	}

	let started = false;
	return {
		analysis,
		cancel(): void {
			if (started) return;
			started = true;
			kill();
		},
		async execute(executeOptions: XonshExecuteOptions): Promise<XonshRunResult> {
			if (started) {
				return { status: "failed", reason: "run already started or cancelled", output: "", truncated: false };
			}
			started = true;
			if (!analysis.ok) {
				kill();
				return { status: "failed", reason: analysis.error, output: "", truncated: false };
			}
			onOutput = executeOptions.onOutput;
			const early = output.bytes();
			if (early.length > 0) onOutput?.(early);
			output.setLimit(executeOptions.maxOutputBytes);
			let outcome: "timed-out" | "aborted" | undefined;
			const timer = setTimeout(() => {
				outcome = "timed-out";
				kill();
			}, executeOptions.timeoutMs);
			const onAbort = () => {
				outcome = "aborted";
				kill();
			};
			if (executeOptions.signal?.aborted) onAbort();
			executeOptions.signal?.addEventListener("abort", onAbort, { once: true });
			// A command that could not be stopped later must not start now.
			const tracked = child.pid !== undefined && (await watcher.tracks(child.pid));
			if (tracked) child.stdin?.end(`${JSON.stringify({ run: true })}\n`);
			else kill();
			await closed;
			clearTimeout(timer);
			executeOptions.signal?.removeEventListener("abort", onAbort);
			const leftovers = await watcher.stopAll();

			const text = output.text();
			if (!leftovers || leftovers.left > 0) {
				const reason = leftovers
					? `${leftovers.left} of its processes could not be stopped`
					: "could not check whether it left processes running";
				return { status: "failed", reason, output: text, truncated: output.truncated };
			}
			if (outcome) return { status: outcome, output: text, truncated: output.truncated };
			if (!tracked) {
				const reason = "macOS did not confirm the sandbox of the run, so nothing was run";
				return { status: "failed", reason, output: text, truncated: output.truncated };
			}
			const result = messages.find((message) => message.type === "result");
			if (!result || typeof result.status !== "number") {
				const reason = spawnError ?? protocolError ?? `runner exited with ${String(exitCode)} without a result`;
				return { status: "failed", reason, output: text, truncated: output.truncated };
			}
			return {
				status: "exited",
				exitCode: result.status,
				output: text,
				truncated: output.truncated,
				...(typeof result.error === "string" ? { error: result.error } : {}),
				...(leftovers.stopped > 0 ? { stoppedProcesses: leftovers.stopped } : {}),
			};
		},
	};
}
