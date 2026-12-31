/**
 * Aïdi's xonsh tool: the engine side of the sandboxed xonsh adapter (ADR 0004).
 *
 * The permission gate calls `prepare` from its tool_call hook. The adapter
 * parses the command in a fresh sandboxed runner and reports its structure;
 * the gate decides from that structure and, on approval, hands the pending
 * run to `approve` under the call's id. The tool's `execute` then runs exactly
 * that parsed command. A call the gate did not approve, or whose command text
 * changed after approval, runs nothing.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	discoverXonsh,
	type PendingXonshRun,
	prepareSandbox,
	readCase,
	startXonshRun,
	type TaskSession,
	type XonshDiscovery,
	type XonshInstallation,
	type XonshRunResult,
	type XonshSandbox,
} from "@aidi/tool-adapters";

export const XONSH_TOOL = "xonsh";

const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_TIMEOUT_SECONDS = 600;
const DEFAULT_BACKGROUND_SECONDS = 3600;
const MAX_BACKGROUND_SECONDS = 24 * 3600;
const MAX_OUTPUT_BYTES = 50 * 1024;
/** An approved run not executed within this window is discarded. */
const APPROVAL_TTL_MS = 120_000;

/** Where a command runs and what it may read besides the case and system tools. */
export interface XonshPlace {
	readonly caseDir: string;
	/** Files outside the case records: registered by hand, or kept by reference. */
	readonly evidence: readonly string[];
	/** The folder inside the case where the command starts. */
	readonly start: string;
}

/** The adapter operations the tool uses; replaced by fakes in tests. */
export interface XonshAdapterPort {
	discover(): XonshDiscovery;
	prepareSandbox(caseDir: string, evidencePaths: readonly string[], start: string): XonshSandbox;
	start(installation: XonshInstallation, sandbox: XonshSandbox, command: string): Promise<PendingXonshRun>;
}

export const realXonshAdapter: XonshAdapterPort = {
	discover: () => discoverXonsh(),
	prepareSandbox,
	start: (installation, sandbox, command) => startXonshRun(installation, sandbox, command),
};

export type PreparedXonshCall =
	| { readonly ok: true; readonly run: PendingXonshRun }
	| { readonly ok: false; readonly reason: string };

export interface XonshParams {
	readonly command: string;
	readonly timeout?: number;
	readonly background?: boolean;
}

/** The time limit a call gets: what it asks for, within the bounds of its mode. */
export function timeLimitSeconds({ timeout, background }: Pick<XonshParams, "timeout" | "background">): number {
	const [normal, most] = background
		? [DEFAULT_BACKGROUND_SECONDS, MAX_BACKGROUND_SECONDS]
		: [DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS];
	const requested = typeof timeout === "number" && Number.isFinite(timeout) ? timeout : normal;
	return Math.min(Math.max(Math.ceil(requested), 1), most);
}

/** What the question showed; a call that differs from it does not run. Only a background question names a limit. */
function approvedShape({ command, background, timeout }: XonshParams): string {
	return JSON.stringify(background ? [command, timeLimitSeconds({ timeout, background })] : [command]);
}

export interface XonshToolResult {
	readonly content: { readonly type: "text"; readonly text: string }[];
	readonly details: {
		readonly status: XonshRunResult["status"] | "not-approved" | "started";
		readonly task?: string;
		readonly exitCode?: number;
		readonly truncated: boolean;
	};
	readonly isError: boolean;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Evidence paths registered by the case at `caseDir`. Fails closed outside a valid case. */
export function caseEvidencePaths(caseDir: string): string[] {
	if (!existsSync(join(caseDir, "case.json"))) {
		throw new Error(`xonsh runs only inside an Aïdi case folder, and ${caseDir} has no case.json`);
	}
	return readCase(caseDir)
		.listEvidence()
		.map((item) => item.source.path);
}

function refused(text: string): XonshToolResult {
	return { content: [{ type: "text", text }], details: { status: "not-approved", truncated: false }, isError: true };
}

function formatResult(result: XonshRunResult, timeoutSeconds: number): XonshToolResult {
	const lines: string[] = [];
	if (result.output.length > 0) lines.push(result.output.replace(/\n$/, ""));
	if (result.truncated) lines.push(`[output truncated: showing the last ${MAX_OUTPUT_BYTES / 1024} KiB]`);
	switch (result.status) {
		case "exited":
			if (result.output.length === 0) lines.push("(no output)");
			if (result.stoppedProcesses) {
				lines.push(
					`[stopped ${result.stoppedProcesses} process(es) still running when the command ended; use background: true for long work]`,
				);
			}
			lines.push(`[exit status ${result.exitCode}]`);
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { status: "exited", exitCode: result.exitCode, truncated: result.truncated },
				isError: result.exitCode !== 0,
			};
		case "timed-out":
			lines.push(`[timed out after ${timeoutSeconds}s; the process was killed]`);
			break;
		case "aborted":
			lines.push("[aborted; the process was killed]");
			break;
		case "failed":
			lines.push(`[failed: ${result.reason}]`);
			break;
	}
	return {
		content: [{ type: "text", text: lines.join("\n") }],
		details: { status: result.status, truncated: result.truncated },
		isError: true,
	};
}

/** Approved, not yet executed xonsh runs, keyed by tool call id. */
export class XonshCalls {
	private readonly adapter: XonshAdapterPort;
	private installation: XonshInstallation | undefined;
	private readonly tasks: TaskSession | undefined;
	private readonly approved = new Map<
		string,
		{
			readonly shape: string;
			readonly caseDir: string;
			readonly run: PendingXonshRun;
			readonly timer: ReturnType<typeof setTimeout>;
		}
	>();

	/** Without `tasks`, background runs are refused. */
	constructor(adapter: XonshAdapterPort = realXonshAdapter, tasks?: TaskSession) {
		this.adapter = adapter;
		this.tasks = tasks;
	}

	/** Why a background run cannot start now, if it cannot. */
	backgroundRefusal(): string | undefined {
		return this.tasks ? this.tasks.refusal() : "background tasks are not available here";
	}

	/** Parses the command in a fresh sandboxed runner. Nothing has run when this resolves. */
	async prepare({ caseDir, evidence, start }: XonshPlace, command: string): Promise<PreparedXonshCall> {
		if (!this.installation) {
			const discovery = this.adapter.discover();
			if (!discovery.ok) return { ok: false, reason: `xonsh is unavailable: ${discovery.reason}` };
			this.installation = discovery.installation;
		}
		try {
			const sandbox = this.adapter.prepareSandbox(caseDir, evidence, start);
			return { ok: true, run: await this.adapter.start(this.installation, sandbox, command) };
		} catch (error) {
			return { ok: false, reason: `xonsh sandbox failed: ${message(error)}` };
		}
	}

	/** The version of xonsh that runs the commands, once one was prepared. */
	get version(): string | undefined {
		return this.installation?.version;
	}

	/** Holds an approved run for one tool call; it is discarded if not executed in time. */
	approve(toolCallId: string, params: XonshParams, caseDir: string, run: PendingXonshRun): void {
		this.discard(toolCallId);
		const timer = setTimeout(() => this.discard(toolCallId), APPROVAL_TTL_MS);
		timer.unref?.();
		this.approved.set(toolCallId, { shape: approvedShape(params), caseDir, run, timer });
	}

	discard(toolCallId: string): void {
		const entry = this.approved.get(toolCallId);
		if (!entry) return;
		clearTimeout(entry.timer);
		entry.run.cancel();
		this.approved.delete(toolCallId);
	}

	/** Runs the approved, already-parsed command for this call, and nothing else. */
	async execute(toolCallId: string, params: XonshParams, signal?: AbortSignal): Promise<XonshToolResult> {
		const entry = this.approved.get(toolCallId);
		if (!entry) return refused("Not run: the permission gate did not approve this xonsh call.");
		clearTimeout(entry.timer);
		this.approved.delete(toolCallId);
		if (entry.shape !== approvedShape(params)) {
			entry.run.cancel();
			return refused("Not run: the call changed after it was approved.");
		}
		const timeoutSeconds = timeLimitSeconds(params);
		if (params.background) return this.startTask(entry, params.command, timeoutSeconds);
		const result = await entry.run.execute({
			timeoutMs: timeoutSeconds * 1000,
			maxOutputBytes: MAX_OUTPUT_BYTES,
			...(signal ? { signal } : {}),
		});
		return formatResult(result, timeoutSeconds);
	}

	private startTask(
		{ run, caseDir }: { readonly run: PendingXonshRun; readonly caseDir: string },
		command: string,
		limitSeconds: number,
	): XonshToolResult {
		if (!this.tasks) {
			run.cancel();
			return refused("Not run: background tasks are not available here.");
		}
		try {
			const { id } = this.tasks.start(run, { command, caseDir, limitMs: limitSeconds * 1000 });
			return {
				content: [
					{
						type: "text",
						text: `Started as ${id}. It runs in the background for at most ${limitSeconds} s. You will get a note when it ends, so do not wait for it or keep checking: go on with other work, or end your turn.`,
					},
				],
				details: { status: "started", task: id, truncated: false },
				isError: false,
			};
		} catch (error) {
			return refused(`Not run: ${message(error)}`);
		}
	}
}

// X1: the ELF line is there because a model spent two calls looking for readelf on
// 2026-12-30. pyelftools is plain Python, so a broken file raises an error there;
// GNU readelf is C and has had a buffer overflow of this kind (CVE-2021-20294).
// X2: pefile does the same for Windows programs. The UPX line says where to write,
// because the frozen original cannot be changed and upx tries exactly that by default.
/** Appended to a parse-failure refusal so the agent can fix its xonsh and retry instead of repeating the mistake. */
export const XONSH_PARSE_HINTS = `xonsh tips (it parses Python first, then subprocess):
- f-string expressions cannot contain a backslash; bind it first, e.g. x = b"\\x7f" then f"{x}".
- set a variable on its own line: $VAR = "value" (not VAR=value cmd).
- no heredocs (<<EOF); build the string in Python.
- $(cmd) captures stdout, $[cmd] runs it, @(expr) passes a Python value as one arg.
- backticks are a regex filename glob, not command substitution.`;

const DESCRIPTION = `Execute a command in xonsh (the Python-powered shell) inside Aïdi's sandbox for the current case. Returns combined stdout and stderr (the last 50 KB) and the exit status.

Sandbox, enforced by macOS Seatbelt (approval never widens it):
- Every call is a fresh process: variables, cd, and functions do not carry over between calls, so do all the steps of one job in a single command.
- No network access.
- It starts in the frozen copy of the current folder, so name its files by relative path.
- Writes only in the case's working folder, which the system prompt names; HOME and TMPDIR point there.
- Reads only the case and system tools.
- No file of the case can be executed.

Approval: the command is parsed before anything runs. Plain commands with literal arguments can match the user's allow rules. Python code, $(...), @(...), redirects, environment expansion, and programs that run other code (bash, python, osascript, xargs, find -exec, ...) always ask the user. Commands that do not parse are refused.

Reading a program without running it, in Python (write it directly, do not use python3 -c):
- Linux (ELF): from elftools.elf.elffile import ELFFile, then ELFFile(open("name", "rb")) gives the header, sections, symbols, and debug data. macOS has no readelf.
- Windows (PE: .exe, .dll): import pefile, then pefile.PE("name") gives the headers, sections with get_entropy(), DIRECTORY_ENTRY_IMPORT, resources, and get_imphash().
- Sections named UPX0 and UPX1 mean it is packed. upx -d -o <a new file in the working folder> <name> writes an unpacked copy; look at both.
- If a package is missing, rabin2 and objdump -p read both kinds.

Background: set background to true for work that may take more than a minute or two, such as hashing or searching a large image. The call returns a task id at once and a note tells you when the task ends. Read output with task_output and stop it with task_stop. Tasks stop when the conversation ends.

This is xonsh, NOT bash: each line parses as Python first, then as a subprocess call.
- Write Python directly, over as many lines as you need; this shell runs it. Wrapping code in python3 -c, bash -c, or sh -c starts a second interpreter, forces an extra approval, and buries your code in a quoted string; just type the statements.
- && and || work, as do Python's and/or. Heredocs (<<EOF) do not; VAR=value cmd is read as a program named VAR=value; use $VAR = "value" on its own line instead.
- Backticks are a regex filename search, not command substitution.
- $(cmd) captures stdout as a string; $[cmd] runs uncaptured.
- @(expr) injects a Python value as one argument: rg pattern @(path).
- A bare name that is also a Python builtin (id, dir, type, ...) runs nothing; use $[id].
- A failing command stops the rest of the call with a non-zero exit status.`;

const PARAMETERS = {
	type: "object",
	properties: {
		command: { type: "string", description: "Xonsh command to execute (xonsh syntax, not bash)" },
		timeout: {
			type: "number",
			minimum: 1,
			maximum: MAX_BACKGROUND_SECONDS,
			description: `Time limit in seconds: default ${DEFAULT_TIMEOUT_SECONDS} and at most ${MAX_TIMEOUT_SECONDS}, or in the background default ${DEFAULT_BACKGROUND_SECONDS} and at most ${MAX_BACKGROUND_SECONDS}`,
		},
		background: {
			type: "boolean",
			description: "Return at once with a task id and keep the command running (default false)",
		},
	},
	required: ["command"],
	additionalProperties: false,
} as const;

/**
 * The engine tool definition. Registered inactive: it is on only when a tool
 * list names it (the `aidi` launcher's default loadout does), never merely
 * because the extension loaded.
 */
export function xonshToolDefinition(calls: XonshCalls) {
	return {
		name: XONSH_TOOL,
		label: "xonsh",
		description: DESCRIPTION,
		promptSnippet:
			"Run xonsh commands in a sandbox scoped to the current case (no network, writes only to its working folder)",
		parameters: PARAMETERS,
		defaultActive: false,
		executionMode: "sequential" as const,
		execute: (toolCallId: string, params: unknown, signal: AbortSignal | undefined) =>
			calls.execute(toolCallId, params as XonshParams, signal),
	};
}
