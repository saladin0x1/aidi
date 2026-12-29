/**
 * Background tasks for one conversation (ADR 0012).
 *
 * A task is an already approved xonsh run that nobody waits for. Its output
 * goes to `<case>/tasks/<id>/output.log` and its description to `task.json`
 * beside it; the sandbox can read that folder but not write it. Closing the
 * session stops every task.
 */
import { createHash, type Hash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { plainText } from "./guest-session.ts";
import type { PendingXonshRun, XonshRunResult } from "./xonsh.ts";

export class TaskSessionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TaskSessionError";
	}
}

/** `stopping` lasts until every process of the task has let go of its output. */
export type TaskState = "running" | "stopping" | "exited" | "timed-out" | "stopped" | "failed";

export interface TaskRecord {
	readonly id: string;
	readonly command: string;
	readonly state: TaskState;
	readonly exitCode: number | null;
	/** Why a failed task could not finish. */
	readonly reason: string | null;
	readonly stoppedBy: "agent" | "user" | "session" | null;
	readonly startedAt: number;
	readonly endedAt: number | null;
	readonly limitMs: number;
	readonly outputPath: string;
	readonly outputBytes: number;
	/** Bytes left out between the start and the end of the output. */
	readonly droppedBytes: number;
}

export interface TaskStart {
	readonly command: string;
	readonly caseDir: string;
	readonly limitMs: number;
}

export interface TaskOutput {
	/** Output with escape sequences and control characters removed. Untrusted data. */
	readonly text: string;
	/** Byte offset to continue from. */
	readonly nextOffset: number;
	readonly more: boolean;
}

export interface TaskSessionOptions {
	readonly maxRunning?: number;
	readonly maxOutputBytes?: number;
	/** How long a stop waits for the processes to go. */
	readonly stopWaitMs?: number;
}

const TAIL_BYTES = 64 * 1024;
const CHUNK_BYTES = 16 * 1024;

export function hasEnded(task: TaskRecord): boolean {
	return task.endedAt !== null;
}

/** Whether a task ended without doing what it was asked to. */
export function hasFailed(task: TaskRecord): boolean {
	return hasEnded(task) && (task.state !== "exited" || task.exitCode !== 0);
}

/**
 * Calls a listener. One that fails, such as a display that is gone, must not
 * make a started task look as if it had not started, or hide its end from others.
 */
function announce(listener: () => void): void {
	try {
		listener();
	} catch {
		// The task's own record is unaffected.
	}
}

/** Bytes at the end of `buffer` that begin a UTF-8 character it does not finish. */
function partialCharacter(buffer: Buffer): number {
	for (let back = 1; back <= Math.min(3, buffer.length); back++) {
		const byte = buffer[buffer.length - back]!;
		if ((byte & 0xc0) === 0x80) continue;
		const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
		return length > back ? back : 0;
	}
	return 0;
}

/** Writes the start of a stream to a file and keeps its end for `finish`. */
class OutputFile {
	bytes = 0;
	dropped = 0;
	private readonly fd: number;
	private readonly limit: number;
	private readonly hash: Hash = createHash("sha256");
	private tail: Buffer = Buffer.alloc(0);

	constructor(path: string, limit: number) {
		this.fd = openSync(path, "wx", 0o600);
		this.limit = limit;
	}

	push(chunk: Buffer): void {
		const room = Math.max(0, this.limit - this.bytes);
		if (room > 0) this.write(chunk.subarray(0, room));
		if (chunk.length <= room) return;
		const rest = Buffer.concat([this.tail, chunk.subarray(room)]);
		this.dropped += Math.max(0, rest.length - TAIL_BYTES);
		this.tail = rest.subarray(Math.max(0, rest.length - TAIL_BYTES));
	}

	/** Adds the kept end, closes the file, and returns its SHA-256. */
	finish(): string {
		if (this.dropped > 0) this.write(Buffer.from(`\n[Aidi left out ${this.dropped} bytes here]\n`));
		if (this.tail.length > 0) this.write(this.tail);
		this.tail = Buffer.alloc(0);
		closeSync(this.fd);
		return this.hash.digest("hex");
	}

	private write(data: Buffer): void {
		let written = 0;
		while (written < data.length) written += writeSync(this.fd, data, written);
		this.hash.update(data);
		this.bytes += data.length;
	}
}

interface Entry {
	task: TaskRecord;
	readonly abort: AbortController;
	readonly done: Promise<void>;
}

/** Creates `<case>/tasks/<id>/` without following a link out of the case. */
function createTaskFolder(caseDir: string, id: string): string {
	const root = join(realpathSync(caseDir), "tasks");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	if (!lstatSync(root).isDirectory()) throw new TaskSessionError(`${root} is not a folder; refusing to write there`);
	const dir = join(root, id);
	mkdirSync(dir, { mode: 0o700 });
	return dir;
}

export class TaskSession {
	readonly maxRunning: number;
	private readonly maxOutputBytes: number;
	private readonly stopWaitMs: number;
	private readonly entries = new Map<string, Entry>();
	private readonly listeners = new Set<() => void>();
	private readonly endListeners = new Set<(task: TaskRecord) => void>();
	private closed = false;

	constructor(options: TaskSessionOptions = {}) {
		this.maxRunning = options.maxRunning ?? 4;
		this.maxOutputBytes = options.maxOutputBytes ?? 64 * 1024 * 1024;
		this.stopWaitMs = options.stopWaitMs ?? 5000;
	}

	/** Every task of this conversation, oldest first. */
	list(): TaskRecord[] {
		return [...this.entries.values()].map(({ task }) => task);
	}

	running(): TaskRecord[] {
		return this.list().filter((task) => !hasEnded(task));
	}

	task(id: string): TaskRecord {
		return this.entry(id).task;
	}

	/** Why another task cannot start now, if it cannot. */
	refusal(): string | undefined {
		if (this.closed) return "this conversation is closing";
		const running = this.running();
		if (running.length < this.maxRunning) return undefined;
		return `${running.length} background tasks are already running (${running.map(({ id }) => id).join(", ")}), which is the limit; wait for one or stop it`;
	}

	/** Calls `listener` on every change until the returned function is called. */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Calls `listener` once for each task that ends. */
	onEnded(listener: (task: TaskRecord) => void): () => void {
		this.endListeners.add(listener);
		return () => this.endListeners.delete(listener);
	}

	/** Runs an approved command and returns at once. The run is cancelled if the task cannot start. */
	start(run: PendingXonshRun, { command, caseDir, limitMs }: TaskStart): TaskRecord {
		const id = `task-${randomUUID().slice(0, 8)}`;
		let dir: string;
		let output: OutputFile;
		try {
			const refusal = this.refusal();
			if (refusal) throw new TaskSessionError(refusal);
			dir = createTaskFolder(caseDir, id);
			output = new OutputFile(join(dir, "output.log"), this.maxOutputBytes);
		} catch (error) {
			run.cancel();
			throw error;
		}
		const task: TaskRecord = {
			id, command, state: "running", exitCode: null, reason: null, stoppedBy: null,
			startedAt: Date.now(), endedAt: null, limitMs, outputPath: join(dir, "output.log"), outputBytes: 0, droppedBytes: 0,
		};
		const version = run.analysis.ok ? run.analysis.version : "unknown";
		const abort = new AbortController();
		let writeError: string | undefined;
		const onOutput = (chunk: Buffer) => {
			if (writeError !== undefined) return;
			try {
				output.push(chunk);
			} catch (error) {
				// A full disk must not let the command run on unrecorded.
				writeError = `its output could not be saved: ${error instanceof Error ? error.message : String(error)}`;
				abort.abort();
				return;
			}
			this.update(id, { outputBytes: output.bytes, droppedBytes: output.dropped });
		};
		const done = run
			.execute({ timeoutMs: limitMs, maxOutputBytes: 0, signal: abort.signal, onOutput })
			.catch((error: unknown): XonshRunResult => ({
				status: "failed", reason: error instanceof Error ? error.message : String(error), output: "", truncated: false,
			}))
			.then((result) => {
				let sha256: string | null = null;
				try {
					sha256 = output.finish();
				} catch (error) {
					writeError ??= `its output could not be saved: ${error instanceof Error ? error.message : String(error)}`;
				}
				const reason = writeError ?? (result.status === "failed" ? result.reason : null);
				this.update(id, {
					state: reason !== null ? "failed" : result.status === "aborted" ? "stopped" : (result.status as TaskState),
					exitCode: result.status === "exited" ? result.exitCode : null,
					reason,
					endedAt: Date.now(),
					outputBytes: output.bytes,
					droppedBytes: output.dropped,
				});
				const ended = this.task(id);
				try {
					this.save(dir, ended, version, sha256);
				} catch {
					// The task is over either way; its first record stays behind and says "running".
				}
				for (const listener of [...this.endListeners]) announce(() => listener(ended));
			});
		this.entries.set(id, { task, abort, done });
		try {
			this.save(dir, task, version, null);
		} catch {
			// Reported through the output file, which is on the same disk.
		}
		this.changed();
		return task;
	}

	/** Reads output from a byte offset, or its newest part, waiting up to `waitMs` for more. */
	async output(id: string, offset?: number, waitMs = 0, signal?: AbortSignal): Promise<TaskOutput> {
		const { outputPath } = this.task(id);
		const from = offset ?? Math.max(0, this.task(id).outputBytes - CHUNK_BYTES);
		const deadline = Date.now() + waitMs;
		while (this.task(id).outputBytes <= from && !hasEnded(this.task(id)) && Date.now() < deadline) {
			await this.pause(deadline - Date.now(), signal);
		}
		const file = await open(outputPath, "r");
		try {
			const { size } = await file.stat();
			const buffer = Buffer.alloc(Math.max(0, Math.min(CHUNK_BYTES, size - from)));
			const { bytesRead } = buffer.length > 0 ? await file.read(buffer, 0, buffer.length, from) : { bytesRead: 0 };
			const read = buffer.subarray(0, bytesRead);
			const atEnd = from + bytesRead >= size && hasEnded(this.task(id));
			const whole = read.subarray(0, read.length - (atEnd ? 0 : partialCharacter(read)));
			const nextOffset = from + whole.length;
			return { text: plainText(whole.toString("utf8")), nextOffset, more: size > nextOffset };
		} finally {
			await file.close();
		}
	}

	/** Kills a task. Returns its record, still `stopping` if a process it started will not let go. */
	async stop(id: string, by: "agent" | "user" | "session"): Promise<TaskRecord> {
		const entry = this.entry(id);
		if (hasEnded(entry.task)) return entry.task;
		this.update(id, { state: "stopping", stoppedBy: entry.task.stoppedBy ?? by });
		entry.abort.abort();
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([entry.done, new Promise((resolve) => (timer = setTimeout(resolve, this.stopWaitMs)))]);
		clearTimeout(timer);
		return this.task(id);
	}

	/** Stops every task and refuses new ones. */
	async close(): Promise<void> {
		this.closed = true;
		await Promise.all(this.running().map(({ id }) => this.stop(id, "session")));
	}

	private entry(id: string): Entry {
		const entry = this.entries.get(id);
		if (!entry) {
			throw new TaskSessionError(`no task ${JSON.stringify(id)} in this conversation (tasks: ${[...this.entries.keys()].join(", ") || "none"})`);
		}
		return entry;
	}

	private update(id: string, change: Partial<TaskRecord>): void {
		const entry = this.entries.get(id);
		if (!entry) return;
		entry.task = { ...entry.task, ...change };
		this.changed();
	}

	private changed(): void {
		for (const listener of [...this.listeners]) announce(listener);
	}

	private save(dir: string, task: TaskRecord, version: string, sha256: string | null): void {
		const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
		const record = {
			schemaVersion: 1,
			id: task.id,
			tool: "xonsh",
			toolVersion: version,
			command: task.command,
			startedAt: iso(task.startedAt),
			endedAt: iso(task.endedAt),
			limitSeconds: task.limitMs / 1000,
			state: task.state,
			exitCode: task.exitCode,
			reason: task.reason,
			stoppedBy: task.stoppedBy,
			output: { file: "output.log", bytes: task.outputBytes, droppedBytes: task.droppedBytes, sha256 },
		};
		const path = join(dir, "task.json");
		writeFileSync(`${path}.tmp`, `${JSON.stringify(record, null, "\t")}\n`, { mode: 0o600 });
		renameSync(`${path}.tmp`, path);
	}

	/** Sleeps until a task changes, the time passes, or the caller aborts. */
	private pause(ms: number, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			const finish = () => {
				clearTimeout(timer);
				this.listeners.delete(finish);
				signal?.removeEventListener("abort", finish);
				if (signal?.aborted) reject(new TaskSessionError("wait cancelled; the task is unaffected"));
				else resolve();
			};
			const timer = setTimeout(finish, Math.max(0, ms));
			this.listeners.add(finish);
			signal?.addEventListener("abort", finish);
			if (signal?.aborted) finish();
		});
	}
}
