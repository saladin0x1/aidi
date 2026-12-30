/**
 * Disposable guests for one harness session (ADR 0006, decision 15).
 *
 * The helper starts with the first guest and owns every guest; when the
 * session closes, or this process dies, the helper removes them. A cancelled
 * wait never cancels the guest: only `destroy` or closing the session ends it.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type GoldenImage, type GuestArch, type ImageRecipe, listGoldenImages, parseImageRecipe } from "./golden-image.ts";
import { startVmd, type VmdClient, VmdError, type VmdGuest } from "./vmd.ts";

export class GuestSessionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GuestSessionError";
	}
}

/** The helper built on this Mac by scripts/build-vmd.zsh. */
export const VMD_HELPER_PATH = fileURLToPath(new URL("../../../apps/vmd/bin/aidi-vmd", import.meta.url));
/** Golden image recipes (ADR 0006, decision 11). */
export const IMAGE_RECIPES_DIR = fileURLToPath(new URL("../../../images", import.meta.url));

export interface GuestSessionOptions {
	readonly helperPath?: string;
	readonly recipesDir?: string;
	/** Aïdi's home; `~/.aidi` unless a test replaces it. */
	readonly homeDir?: string;
}

/** One recipe or baked image, as this Mac can use it. */
export interface AvailableImage {
	readonly recipe: string;
	readonly release: string;
	/** Only a "ready" image can start a guest. */
	readonly status: "ready" | "not baked" | "not for this Mac";
	readonly diskBytes: number | null;
	readonly sha256: string | null;
}

/** A guest and what this session knows about it. */
export interface GuestRecord {
	readonly guest: VmdGuest;
	/** Null for an orphaned guest, whose origin is unknown. */
	readonly recipe: string | null;
	readonly startedAt: number | null;
	/** Has a screen, so `show` can open a window on it. */
	readonly screen: boolean;
	/** Booted ahead of time and waiting for the next `start`. */
	readonly spare: boolean;
	readonly events: readonly { readonly at: number; readonly state: VmdGuest["state"]; readonly reason: string | null }[];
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
const GUEST_ARCH: GuestArch = process.arch === "arm64" ? "arm64" : "x86_64";
const MAX_EVENTS = 200;
const LOG_CHUNK_BYTES = 16 * 1024;

/** Removes terminal escape sequences and control characters other than newline and tab. */
export function plainText(raw: string): string {
	return raw
		.replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/g, "")
		.replace(/[^\P{Cc}\n\t]|\p{Cf}/gu, "");
}

export class GuestSession {
	private readonly helperPath: string;
	private readonly recipesDir: string;
	private readonly homeDir: string;
	private client: Promise<VmdClient> | undefined;
	private guests = new Map<string, GuestRecord>();
	private orphans: GuestRecord[] = [];
	private listeners = new Set<() => void>();
	private warming = false;

	constructor(options: GuestSessionOptions = {}) {
		this.helperPath = options.helperPath ?? VMD_HELPER_PATH;
		this.recipesDir = options.recipesDir ?? IMAGE_RECIPES_DIR;
		this.homeDir = options.homeDir ?? join(homedir(), ".aidi");
	}

	/** Every recipe Aïdi ships and every image baked on this Mac, one entry per recipe. */
	async images(): Promise<AvailableImage[]> {
		const baked = new Map<string, GoldenImage>();
		for (const image of await listGoldenImages(join(this.homeDir, "images"))) {
			if (image.manifest.arch === GUEST_ARCH) baked.set(image.manifest.recipe, image);
		}
		const recipes: ImageRecipe[] = [];
		for (const file of existsSync(this.recipesDir) ? await readdir(this.recipesDir) : []) {
			if (file.endsWith(".json")) recipes.push(parseImageRecipe(JSON.parse(await readFile(join(this.recipesDir, file), "utf8"))));
		}
		const ready = [...baked.values()].map(({ manifest }): AvailableImage => ({
			recipe: manifest.recipe, release: manifest.release, status: "ready", diskBytes: manifest.disk.bytes, sha256: manifest.disk.sha256,
		}));
		const missing = recipes.filter(({ name }) => !baked.has(name)).map((recipe): AvailableImage => ({
			recipe: recipe.name, release: recipe.release, status: recipe.sources[GUEST_ARCH] ? "not baked" : "not for this Mac", diskBytes: null, sha256: null,
		}));
		return [...ready, ...missing].sort((a, b) => (a.recipe < b.recipe ? -1 : 1));
	}

	/** This session's guests in start order, then orphaned ones found by `findOrphans`. */
	list(): GuestRecord[] {
		return [...this.guests.values(), ...this.orphans];
	}

	/** Looks for guests a killed helper left behind. Starts the helper only if there is something to look at. */
	async findOrphans(): Promise<void> {
		const runs = join(this.homeDir, "runs");
		const names = existsSync(runs) ? (await readdir(runs)).filter((name) => !name.startsWith(".") && !this.guests.has(name)) : [];
		const found = names.length === 0 ? [] : await this.withClient((client) => client.guests());
		this.orphans = found
			.filter((guest) => guest.state === "orphaned")
			.map((guest) => ({ guest, recipe: null, startedAt: null, screen: false, spare: false, events: [] }));
		this.wake();
	}

	/** Calls `listener` on every guest change until the returned function is called. */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/**
	 * Gives a fresh guest of a recipe's newest golden image: the warm one if it
	 * fits, or else a new one that has only begun to boot. With `window`, the user
	 * can watch its screen.
	 */
	async start(recipe: string, { window = false }: { readonly window?: boolean } = {}): Promise<VmdGuest> {
		const spare = [...this.guests.values()].find(
			(record) => record.spare && record.recipe === recipe && !ENDED.has(record.guest.state) && (record.screen || !window),
		);
		if (spare) {
			// Nobody used it before, so it is as fresh as a new one. Taken before any wait, so only once.
			this.guests.set(spare.guest.vm, { ...spare, spare: false });
			this.wake();
		}
		const guest = spare?.guest ?? (await this.create(recipe, { screen: window, spare: false }));
		if (window) await this.show(guest.vm);
		return this.guest(guest.vm);
	}

	/**
	 * Boots one guest ahead of time for the next `start`. It has a screen, so that
	 * it fits whatever is asked for. There is at most one: each holds 1 GiB.
	 */
	async warm(recipe: string): Promise<VmdGuest> {
		const spare = [...this.guests.values()].find((record) => record.spare && !ENDED.has(record.guest.state));
		if (spare || this.warming) throw new GuestSessionError("a VM is already warm; start it, or stop it first");
		this.warming = true;
		try {
			return await this.create(recipe, { screen: true, spare: true });
		} finally {
			this.warming = false;
		}
	}

	/** Opens a window with the guest's screen for the user, or brings it to the front. Watch only. */
	async show(vm: string): Promise<void> {
		this.guest(vm);
		await this.withClient((client) => client.operateGuest("vm.show", vm));
	}

	private async create(
		recipe: string,
		{ screen, spare }: { readonly screen: boolean; readonly spare: boolean },
	): Promise<VmdGuest> {
		const images = await listGoldenImages(join(this.homeDir, "images"));
		const image = images.filter(({ manifest }) => manifest.recipe === recipe && manifest.arch === GUEST_ARCH).at(-1);
		if (!image) {
			const baked = [...new Set(images.map(({ manifest }) => manifest.recipe))].join(", ") || "none";
			throw new GuestSessionError(`no golden image for ${JSON.stringify(recipe)} (baked: ${baked}); the user can run: aidi vm image bake <recipe>`);
		}
		const vm = `vm-${randomUUID().slice(0, 8)}`;
		return this.withClient(async (client) => {
			const guest = await client.createGuest(vm, image.manifest.disk.sha256, "run", screen);
			const now = Date.now();
			const events = [{ at: now, state: guest.state, reason: guest.reason }];
			this.guests.set(vm, { guest, recipe, startedAt: now, screen, spare, events });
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
		const record = this.guests.get(vm);
		if (!record) {
			throw new GuestSessionError(`no guest ${JSON.stringify(vm)} in this session (running: ${[...this.guests.keys()].join(", ") || "none"})`);
		}
		return record.guest;
	}

	/** The last part of a guest's console output. Hostile data, stripped like `log`. */
	async tail(vm: string): Promise<{ readonly text: string; readonly bytes: number }> {
		const { serialLog } = this.guest(vm);
		if (serialLog === null) return { text: "", bytes: 0 };
		const file = await open(serialLog, "r");
		let bytes: number;
		try {
			bytes = (await file.stat()).size;
		} finally {
			await file.close();
		}
		return { text: (await this.log(vm, Math.max(0, bytes - LOG_CHUNK_BYTES))).text, bytes };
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

	/**
	 * Waits for a login prompt on the console. The console belongs to the guest,
	 * so this suggests that it booted and proves nothing.
	 */
	async waitForLogin(vm: string, limitMs: number, signal?: AbortSignal): Promise<"login prompt" | "ended" | "no login prompt"> {
		const deadline = Date.now() + limitMs;
		let recent = "";
		let offset = 0;
		while (true) {
			const left = deadline - Date.now();
			if (left <= 0) return "no login prompt";
			const log = await this.log(vm, offset, left, signal);
			recent = (recent + log.text).slice(-4096);
			offset = log.nextOffset;
			if (/ login: *$/m.test(recent)) return "login prompt";
			if (ENDED.has(log.state) && !log.more) return "ended";
		}
	}

	/** Shuts a guest down, by force if it does not comply, and deletes everything it had. */
	async destroy(vm: string): Promise<VmdGuest> {
		const orphan = this.orphans.find(({ guest }) => guest.vm === vm);
		if (orphan) {
			await this.withClient((client) => client.operateGuest("vm.destroy", vm));
			this.orphans = this.orphans.filter((other) => other !== orphan);
			this.wake();
			return orphan.guest;
		}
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
			this.wake();
			return last;
		});
	}

	/** Ends the helper, which destroys any remaining guest. */
	async close(): Promise<void> {
		const client = this.client;
		this.forget();
		await (await client?.catch(() => undefined))?.close();
	}

	private wake(): void {
		for (const listener of [...this.listeners]) listener();
	}

	private forget(): void {
		this.client = undefined;
		this.guests = new Map();
		this.wake();
	}

	private async withClient<T>(use: (client: VmdClient) => Promise<T>): Promise<T> {
		if (!existsSync(this.helperPath)) {
			throw new GuestSessionError(`aidi-vmd is not built: ${this.helperPath} (the user can run scripts/build-vmd.zsh)`);
		}
		this.client ??= startVmd(this.helperPath, {
			homeDir: this.homeDir,
			timeoutMs: 30_000,
			onGuest: (guest) => {
				// A closing helper still reports guests this session has let go of.
				const record = this.guests.get(guest.vm);
				if (!record) return;
				const event = { at: Date.now(), state: guest.state, reason: guest.reason };
				this.guests.set(guest.vm, { ...record, guest, events: [...record.events, event].slice(-MAX_EVENTS) });
				this.wake();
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
