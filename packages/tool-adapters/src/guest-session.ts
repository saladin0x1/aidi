/**
 * Disposable guests for one harness session (ADR 0006, decision 15).
 *
 * The helper starts with the first guest and owns every guest; when the
 * session closes, or this process dies, the helper removes them. A cancelled
 * wait never cancels the guest: only `destroy` or closing the session ends it.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type GuestArch, listGoldenImages } from "./golden-image.ts";
import { startVmd, type VmdClient, VmdError, type VmdGuest } from "./vmd.ts";

export class GuestSessionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GuestSessionError";
	}
}

export interface GuestSessionOptions {
	readonly helperPath: string;
	/** Aïdi's home; `~/.aidi` unless a test replaces it. */
	readonly homeDir?: string;
}

export interface GuestLog {
	/** Console text with escape sequences and control characters removed. Hostile data. */
	readonly text: string;
	/** Byte offset to continue from. */
	readonly nextOffset: number;
	readonly state: VmdGuest["state"];
	readonly more: boolean;
	readonly truncated: boolean;
}

const ENDED: ReadonlySet<VmdGuest["state"]> = new Set(["stopped", "failed"]);
const LOG_CHUNK_BYTES = 16 * 1024;

/** Removes terminal escape sequences and control characters other than newline and tab. */
export function plainText(raw: string): string {
	return raw
		.replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/g, "")
		.replace(/[^\P{Cc}\n\t]|\p{Cf}/gu, "");
}

export class GuestSession {
	private readonly options: GuestSessionOptions;
	private readonly homeDir: string;
	private client: Promise<VmdClient> | undefined;
	private guests = new Map<string, VmdGuest>();
	private listeners = new Set<() => void>();

	constructor(options: GuestSessionOptions) {
		this.options = options;
		this.homeDir = options.homeDir ?? join(homedir(), ".aidi");
	}

	/** Clones the newest golden image of a recipe and begins booting it. Returns before the guest is up. */
	async start(recipe: string): Promise<VmdGuest> {
		const arch: GuestArch = process.arch === "arm64" ? "arm64" : "x86_64";
		const images = await listGoldenImages(join(this.homeDir, "images"));
		const image = images.filter(({ manifest }) => manifest.recipe === recipe && manifest.arch === arch).at(-1);
		if (!image) {
			const baked = [...new Set(images.map(({ manifest }) => manifest.recipe))].join(", ") || "none";
			throw new GuestSessionError(`no golden image for ${JSON.stringify(recipe)} (baked: ${baked}); the user can run: aidi vm image bake <recipe>`);
		}
		const vm = `vm-${randomUUID().slice(0, 8)}`;
		return this.withClient(async (client) => {
			this.guests.set(vm, await client.createGuest(vm, image.manifest.disk.sha256));
			try {
				await client.operateGuest("vm.start", vm);
			} catch (error) {
				await client.operateGuest("vm.destroy", vm).catch(() => {});
				this.guests.delete(vm);
				throw error;
			}
			return this.guest(vm);
		});
	}

	guest(vm: string): VmdGuest {
		const guest = this.guests.get(vm);
		if (!guest) {
			throw new GuestSessionError(`no guest ${JSON.stringify(vm)} in this session (running: ${[...this.guests.keys()].join(", ") || "none"})`);
		}
		return guest;
	}

	/** Reads console output from a byte offset, waiting up to `waitMs` for some to appear. */
	async log(vm: string, offset: number, waitMs = 0, signal?: AbortSignal): Promise<GuestLog> {
		const path = this.guest(vm).serialLog;
		if (path === null) throw new GuestSessionError(`guest ${vm} has no console log`);
		const file = await open(path, "r");
		try {
			const deadline = Date.now() + waitMs;
			while ((await file.stat()).size <= offset && Date.now() < deadline && !ENDED.has(this.guest(vm).state)) {
				await this.pause(Math.min(250, deadline - Date.now()), signal);
			}
			const { size } = await file.stat();
			const buffer = Buffer.alloc(Math.max(0, Math.min(LOG_CHUNK_BYTES, size - offset)));
			const { bytesRead } = buffer.length > 0 ? await file.read(buffer, 0, buffer.length, offset) : { bytesRead: 0 };
			const nextOffset = offset + bytesRead;
			return {
				text: plainText(buffer.subarray(0, bytesRead).toString("utf8")),
				nextOffset,
				state: this.guest(vm).state,
				more: size > nextOffset,
				// The helper stops writing at its limit.
				truncated: size >= 16 * 1024 * 1024,
			};
		} finally {
			await file.close();
		}
	}

	/** Shuts a guest down, by force if it does not comply, and deletes everything it had. */
	async destroy(vm: string): Promise<VmdGuest> {
		this.guest(vm);
		return this.withClient(async (client) => {
			await this.until(vm, (state) => state !== "booting", 30_000);
			if (this.guest(vm).state === "running") {
				await client.operateGuest("vm.stop", vm).catch((error: unknown) => {
					// It may have shut itself down in the meantime.
					if (!ENDED.has(this.guest(vm).state)) throw error;
				});
			}
			await this.until(vm, (state) => ENDED.has(state), 40_000);
			const last = this.guest(vm);
			await client.operateGuest("vm.destroy", vm);
			this.guests.delete(vm);
			return last;
		});
	}

	/** Ends the helper, which destroys any remaining guest. */
	async close(): Promise<void> {
		const client = this.client;
		this.forget();
		await (await client?.catch(() => undefined))?.close();
	}

	private forget(): void {
		this.client = undefined;
		this.guests = new Map();
		for (const wake of this.listeners) wake();
	}

	private async withClient<T>(use: (client: VmdClient) => Promise<T>): Promise<T> {
		if (!existsSync(this.options.helperPath)) {
			throw new GuestSessionError(`aidi-vmd is not built: ${this.options.helperPath} (the user can run scripts/build-vmd.zsh)`);
		}
		this.client ??= startVmd(this.options.helperPath, {
			homeDir: this.homeDir,
			timeoutMs: 30_000,
			onGuest: (guest) => {
				// A closing helper still reports guests this session has let go of.
				if (this.guests.has(guest.vm)) this.guests.set(guest.vm, guest);
				for (const wake of this.listeners) wake();
			},
		});
		try {
			return await use(await this.client);
		} catch (error) {
			// Anything but a refusal means the helper is gone, and its guests with it.
			if (error instanceof VmdError && error.stage !== "remote") this.forget();
			throw error;
		}
	}

	private async until(vm: string, done: (state: VmdGuest["state"]) => boolean, limitMs: number): Promise<void> {
		const deadline = Date.now() + limitMs;
		while (!done(this.guest(vm).state)) {
			if (Date.now() >= deadline) throw new GuestSessionError(`guest ${vm} is still ${this.guest(vm).state} after ${limitMs / 1000} s`);
			await this.pause(Math.min(1000, deadline - Date.now()));
		}
	}

	/** Sleeps until a guest changes state, the time passes, or the caller aborts. */
	private pause(ms: number, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			const finish = () => {
				clearTimeout(timer);
				this.listeners.delete(finish);
				signal?.removeEventListener("abort", finish);
				if (signal?.aborted) reject(new GuestSessionError("wait cancelled; the guest is unaffected"));
				else resolve();
			};
			const timer = setTimeout(finish, Math.max(0, ms));
			this.listeners.add(finish);
			signal?.addEventListener("abort", finish);
			if (signal?.aborted) finish();
		});
	}
}
