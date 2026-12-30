/**
 * Turns a stock golden image into a prepared one (ADR 0006, decision 7).
 *
 * A stock cloud image repeats its first-boot setup in every guest. The helper
 * boots one air-gapped guest that finishes this setup, switches off services
 * that are useless offline, removes per-machine identities, and powers off.
 * Its disk then becomes a second golden image that boots faster.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type GoldenImage, GoldenImageError, type GoldenImageManifest, hashFile, listGoldenImages } from "./golden-image.ts";
import { startVmd, type VmdGuest } from "./vmd.ts";

/** 2 added the shell of ADR 0017. An image of an older version is made again. */
const PREPARED_VERSION = 2;
const PREPARED_MARKER = `AIDI-PREPARED-${PREPARED_VERSION}`;
const LIMIT_MS = 5 * 60_000;

export interface PrepareOptions {
	/** Aïdi's home, normally `~/.aidi`. */
	readonly homeDir: string;
	readonly helperPath: string;
	readonly signal?: AbortSignal;
	readonly onStep?: (step: string) => void;
}

/** Returns the prepared form of a stock image, making it first if it is missing. */
export async function ensurePreparedImage(stock: GoldenImage, options: PrepareOptions): Promise<GoldenImage & { readonly reused: boolean }> {
	const storeDir = join(options.homeDir, "images");
	const existing = (await listGoldenImages(storeDir)).find(
		({ manifest: { prepared } }) => prepared?.fromDisk === stock.manifest.disk.sha256 && prepared.version === PREPARED_VERSION,
	);
	if (existing) return { ...existing, reused: true };

	const vm = `prepare-${randomUUID().slice(0, 8)}`;
	let last: VmdGuest | undefined;
	let changed = () => {};
	const client = await startVmd(options.helperPath, {
		homeDir: options.homeDir,
		timeoutMs: 30_000,
		onGuest: (guest) => {
			last = guest;
			changed();
		},
	});
	const staging = join(storeDir, `.staging-${randomUUID()}`);
	try {
		options.onStep?.("booting once to finish the first-boot setup (about a minute)");
		await client.createGuest(vm, stock.manifest.disk.sha256, "prepare");
		await client.operateGuest("vm.start", vm);
		const deadline = Date.now() + LIMIT_MS;
		while (last?.state !== "stopped" && last?.state !== "failed") {
			options.signal?.throwIfAborted();
			if (Date.now() >= deadline) throw new GoldenImageError("preparation-failed", `the guest was still running after ${LIMIT_MS / 60_000} minutes`);
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, 1000);
				changed = () => {
					clearTimeout(timer);
					resolve();
				};
			});
		}
		const serialLog = last.serialLog;
		if (last.state === "failed" || last.reason !== null || serialLog === null) {
			throw new GoldenImageError("preparation-failed", `the guest ended early: ${last.reason ?? last.state}`);
		}
		// The guest has run nothing but the publisher's image and Aïdi's own script.
		if (!(await readFile(serialLog, "latin1")).includes(PREPARED_MARKER)) {
			throw new GoldenImageError("preparation-failed", "the guest shut down without finishing its setup");
		}

		options.onStep?.("hashing the prepared disk");
		await mkdir(staging, { mode: 0o700 });
		const diskPath = join(staging, "disk.raw");
		await copyFile(join(dirname(serialLog), "disk.raw"), diskPath, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
		await chmod(diskPath, 0o444);
		const file = await open(diskPath, "r");
		const disk = await hashFile(file, options.signal).finally(() => file.close());
		const manifest: GoldenImageManifest = {
			...stock.manifest,
			disk: { file: "disk.raw", ...disk },
			prepared: { fromDisk: stock.manifest.disk.sha256, version: PREPARED_VERSION, helper: client.helper.commit },
			bakedAt: new Date().toISOString(),
		};
		await writeFile(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o444 });
		const finalDir = join(storeDir, disk.sha256);
		await rename(staging, finalDir);
		return { diskPath: join(finalDir, "disk.raw"), manifest, reused: false };
	} finally {
		// Closing the helper destroys the guest.
		await client.close();
		await rm(staging, { recursive: true, force: true });
	}
}
