import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const WATCHER_PATH = fileURLToPath(new URL("../runtime/run_watcher.py", import.meta.url));

/** What a run left behind: processes that were stopped, and any that could not be. */
export interface RunLeftovers {
	readonly stopped: number;
	readonly left: number;
}

/**
 * Stops everything one sandboxed run started, also what left its process group.
 * It is a process of its own, outside the sandbox: the command cannot signal
 * it, and it still does its work when Aïdi is killed, because its input closes.
 */
export class RunWatcher {
	/** Names the run in its sandbox profile (S16). */
	readonly tag = `dev.aidi.run.${randomUUID()}`;
	private readonly child;
	private readonly replies: AsyncIterator<string>;
	private stopping: Promise<RunLeftovers | undefined> | undefined;

	constructor(python: string) {
		// A session of its own, so that Ctrl-C in the terminal does not end it early.
		this.child = spawn(python, ["-I", "-S", "-B", WATCHER_PATH, this.tag], {
			stdio: ["pipe", "pipe", "ignore"],
			env: {},
			detached: true,
		});
		this.child.on("error", () => {});
		this.child.stdin.on("error", () => {});
		this.replies = createInterface({ input: this.child.stdout })[Symbol.asyncIterator]();
	}

	/** Whether macOS confirms that `pid` carries the tag. If not, nothing may run. */
	async tracks(pid: number): Promise<boolean> {
		this.child.stdin.write(`${JSON.stringify({ pid })}\n`);
		return (await this.reply())?.tracking === true;
	}

	/** Stops the run's processes. Resolves to undefined if the watcher gave no answer. */
	stopAll(): Promise<RunLeftovers | undefined> {
		this.stopping ??= (async () => {
			this.child.stdin.end();
			const reply = await this.reply();
			const { stopped, left } = reply ?? {};
			return typeof stopped === "number" && typeof left === "number" ? { stopped, left } : undefined;
		})();
		return this.stopping;
	}

	private async reply(): Promise<Record<string, unknown> | undefined> {
		const { value, done } = await this.replies.next();
		if (done) return undefined;
		try {
			const message = JSON.parse(value) as unknown;
			return typeof message === "object" && message !== null ? (message as Record<string, unknown>) : undefined;
		} catch {
			return undefined;
		}
	}
}
