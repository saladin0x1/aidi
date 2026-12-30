/**
 * Golden images: read-only base disks baked from the recipes in `images/`
 * (ADR 0006, decisions 7 and 11).
 *
 * This runs in the harness, not in aidi-vmd: the helper holds the
 * virtualization entitlement, so network access and image parsing stay out of
 * it. A source file is accepted only if it matches the size and SHA-256 pinned
 * in the recipe. Downloading happens only when the caller says the user
 * allowed it.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { chmod, copyFile, type FileHandle, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { convertQcow2ToRaw, Qcow2Error } from "./qcow2.ts";

export type GuestArch = "x86_64" | "arm64";

export interface ImageSource {
	readonly url: string;
	readonly format: "qcow2";
	readonly bytes: number;
	readonly sha256: string;
}

export interface ImageRecipe {
	readonly schemaVersion: 1;
	readonly name: string;
	readonly publisher: string;
	readonly release: string;
	/** Where the pinned hashes came from, and what was not checked. */
	readonly hashOrigin: string;
	readonly sources: Readonly<Partial<Record<GuestArch, ImageSource>>>;
}

/** The provenance record stored beside each golden disk. */
export interface GoldenImageManifest {
	readonly schemaVersion: 1;
	readonly recipe: string;
	readonly release: string;
	readonly publisher: string;
	readonly arch: GuestArch;
	readonly source: ImageSource & { readonly obtained: "download" | "local-file"; readonly hashOrigin: string };
	readonly disk: { readonly file: "disk.raw"; readonly bytes: number; readonly sha256: string };
	/** Present when the stock image was booted once to finish its setup (see prepare-image.ts). */
	readonly prepared?: { readonly fromDisk: string; readonly version: 1 | 2; readonly helper: string };
	readonly bakedAt: string;
	readonly bakedBy: { readonly aidi: string; readonly node: string };
}

export interface GoldenImage {
	readonly diskPath: string;
	readonly manifest: GoldenImageManifest;
}

export type GoldenImageErrorCode =
	| "invalid-recipe"
	| "no-source"
	| "network-not-allowed"
	| "download-failed"
	| "source-mismatch"
	| "unsupported-image"
	| "preparation-failed"
	| "damaged-store";

export class GoldenImageError extends Error {
	readonly code: GoldenImageErrorCode;
	constructor(code: GoldenImageErrorCode, message: string) {
		super(message);
		this.name = "GoldenImageError";
		this.code = code;
	}
}

export type SourceChoice =
	| { readonly kind: "local-file"; readonly path: string }
	| { readonly kind: "download"; readonly allowed: boolean };

export interface BakeOptions {
	/** The image store, normally `~/.aidi/images`. */
	readonly storeDir: string;
	readonly arch: GuestArch;
	readonly source: SourceChoice;
	readonly aidiVersion: string;
	readonly signal?: AbortSignal;
	readonly onStep?: (step: string) => void;
	/** Replaced by tests. */
	readonly fetch?: typeof fetch;
	/** Longest silence tolerated while downloading. */
	readonly stallMs?: number;
	readonly now?: () => Date;
}

// ---------------------------------------------------------------- validation

type Fields = Readonly<Record<string, unknown>>;
const HEX64 = /^[0-9a-f]{64}$/;

function record(value: unknown, where: string, required: readonly string[], optional: readonly string[] = []): Fields {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${where} is not an object`);
	const fields = value as Fields;
	const missing = required.find((key) => !(key in fields));
	if (missing !== undefined) throw new Error(`${where} is missing ${missing}`);
	const extra = Object.keys(fields).find((key) => !required.includes(key) && !optional.includes(key));
	if (extra !== undefined) throw new Error(`${where} has unexpected member ${JSON.stringify(extra)}`);
	return fields;
}

function text(fields: Fields, key: string, where: string, pattern: RegExp = /^[^\p{Cc}]{1,512}$/u): string {
	const value = fields[key];
	if (typeof value !== "string" || !pattern.test(value)) throw new Error(`${where}.${key} is invalid`);
	return value;
}

function size(fields: Fields, key: string, where: string): number {
	const value = fields[key];
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error(`${where}.${key} is invalid`);
	return value;
}

function sourceOf(fields: Fields, where: string): ImageSource {
	const url = text(fields, "url", where);
	const parsed = URL.canParse(url) ? new URL(url) : undefined;
	if (parsed?.protocol !== "https:" || parsed.username || parsed.password) throw new Error(`${where}.url must be a plain https URL`);
	if (fields.format !== "qcow2") throw new Error(`${where}.format must be qcow2`);
	return { url, format: "qcow2", bytes: size(fields, "bytes", where), sha256: text(fields, "sha256", where, HEX64) };
}

export function parseImageRecipe(value: unknown): ImageRecipe {
	try {
		const root = record(value, "recipe", ["schemaVersion", "name", "publisher", "release", "hashOrigin", "sources"]);
		if (root.schemaVersion !== 1) throw new Error("recipe.schemaVersion must be 1");
		const raw = record(root.sources, "sources", [], ["x86_64", "arm64"]);
		const sources: Partial<Record<GuestArch, ImageSource>> = {};
		for (const arch of ["x86_64", "arm64"] as const) {
			if (raw[arch] === undefined) continue;
			sources[arch] = sourceOf(record(raw[arch], arch, ["url", "format", "bytes", "sha256"]), arch);
		}
		return {
			schemaVersion: 1,
			name: text(root, "name", "recipe", /^[a-z0-9][a-z0-9.-]{0,63}$/),
			publisher: text(root, "publisher", "recipe"),
			release: text(root, "release", "recipe"),
			hashOrigin: text(root, "hashOrigin", "recipe"),
			sources,
		};
	} catch (error) {
		throw new GoldenImageError("invalid-recipe", error instanceof Error ? error.message : String(error));
	}
}

function preparedOf(value: unknown): NonNullable<GoldenImageManifest["prepared"]> {
	const fields = record(value, "prepared", ["fromDisk", "version", "helper"]);
	if (fields.version !== 1 && fields.version !== 2) throw new Error("prepared.version must be 1 or 2");
	return { fromDisk: text(fields, "fromDisk", "prepared", HEX64), version: fields.version, helper: text(fields, "helper", "prepared") };
}

function parseManifest(value: unknown): GoldenImageManifest {
	const root = record(value, "manifest", [
		"schemaVersion", "recipe", "release", "publisher", "arch", "source", "disk", "bakedAt", "bakedBy",
	], ["prepared"]);
	if (root.schemaVersion !== 1) throw new Error("manifest.schemaVersion must be 1");
	if (root.arch !== "x86_64" && root.arch !== "arm64") throw new Error("manifest.arch is invalid");
	const source = record(root.source, "source", ["url", "format", "bytes", "sha256", "obtained", "hashOrigin"]);
	if (source.obtained !== "download" && source.obtained !== "local-file") throw new Error("source.obtained is invalid");
	const disk = record(root.disk, "disk", ["file", "bytes", "sha256"]);
	if (disk.file !== "disk.raw") throw new Error("disk.file is invalid");
	const bakedBy = record(root.bakedBy, "bakedBy", ["aidi", "node"]);
	return {
		schemaVersion: 1,
		recipe: text(root, "recipe", "manifest"),
		release: text(root, "release", "manifest"),
		publisher: text(root, "publisher", "manifest"),
		arch: root.arch,
		source: { ...sourceOf(source, "source"), obtained: source.obtained, hashOrigin: text(source, "hashOrigin", "source") },
		disk: { file: "disk.raw", bytes: size(disk, "bytes", "disk"), sha256: text(disk, "sha256", "disk", HEX64) },
		...(root.prepared === undefined ? {} : { prepared: preparedOf(root.prepared) }),
		bakedAt: text(root, "bakedAt", "manifest"),
		bakedBy: { aidi: text(bakedBy, "aidi", "bakedBy"), node: text(bakedBy, "node", "bakedBy") },
	};
}

// --------------------------------------------------------------------- store

/**
 * Golden images in the store, sorted by recipe and release, prepared ones last,
 * so the last match for a recipe is the one to boot. A damaged entry is
 * an error, not a gap. Disks are checked for size and write protection here,
 * not re-hashed.
 */
export async function listGoldenImages(storeDir: string): Promise<GoldenImage[]> {
	if (!existsSync(storeDir)) return [];
	const images: GoldenImage[] = [];
	for (const name of (await readdir(storeDir)).filter((entry) => HEX64.test(entry))) {
		const dir = join(storeDir, name);
		try {
			const manifest = parseManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
			if (manifest.disk.sha256 !== name) throw new Error("manifest does not match its folder");
			const diskPath = join(dir, manifest.disk.file);
			const stat = await lstat(diskPath);
			if (!stat.isFile() || stat.size !== manifest.disk.bytes) throw new Error("disk size does not match the manifest");
			if ((stat.mode & 0o222) !== 0) throw new Error("disk is writable");
			images.push({ diskPath, manifest });
		} catch (error) {
			throw new GoldenImageError("damaged-store", `${dir}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const key = ({ manifest: m }: GoldenImage) => `${m.recipe} ${m.release} ${m.arch} ${m.prepared ? 1 : 0} ${m.bakedAt}`;
	return images.sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

export async function hashFile(file: FileHandle, signal?: AbortSignal): Promise<{ bytes: number; sha256: string }> {
	const hash = createHash("sha256");
	const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
	let bytes = 0;
	while (true) {
		signal?.throwIfAborted();
		const { bytesRead } = await file.read(buffer, 0, buffer.length, bytes);
		if (bytesRead === 0) return { bytes, sha256: hash.digest("hex") };
		hash.update(buffer.subarray(0, bytesRead));
		bytes += bytesRead;
	}
}

async function download(source: ImageSource, path: string, options: BakeOptions): Promise<void> {
	const stallMs = options.stallMs ?? 60_000;
	const stalled = new AbortController();
	let timer = setTimeout(() => stalled.abort(), stallMs);
	const signal = options.signal ? AbortSignal.any([options.signal, stalled.signal]) : stalled.signal;
	const file = await open(path, "wx", 0o600);
	try {
		const response = await (options.fetch ?? fetch)(source.url, { redirect: "manual", signal });
		if (response.status !== 200 || !response.body) {
			await response.body?.cancel();
			const moved = response.status >= 300 && response.status < 400;
			const hint = moved ? "; the publisher moved this release, and redirects are not followed: update the recipe" : "";
			throw new GoldenImageError("download-failed", `${source.url} answered ${response.status}${hint}`);
		}
		let bytes = 0;
		for await (const chunk of response.body) {
			clearTimeout(timer);
			timer = setTimeout(() => stalled.abort(), stallMs);
			bytes += chunk.byteLength;
			if (bytes > source.bytes) throw new GoldenImageError("source-mismatch", `download exceeds the pinned ${source.bytes} bytes`);
			await file.writeFile(chunk);
		}
	} catch (error) {
		if (error instanceof GoldenImageError) throw error;
		options.signal?.throwIfAborted();
		const reason = stalled.signal.aborted ? `no data for ${stallMs} ms` : error instanceof Error ? error.message : String(error);
		throw new GoldenImageError("download-failed", `${source.url}: ${reason}`);
	} finally {
		clearTimeout(timer);
		await file.close();
	}
}

/**
 * Returns the golden image for a recipe, baking it first if it is missing.
 * Either a complete, verified image appears in the store or nothing does.
 */
export async function ensureGoldenImage(recipe: ImageRecipe, options: BakeOptions): Promise<GoldenImage & { readonly reused: boolean }> {
	const source = recipe.sources[options.arch];
	if (!source) throw new GoldenImageError("no-source", `${recipe.name} has no ${options.arch} source`);
	const existing = (await listGoldenImages(options.storeDir)).find(
		({ manifest }) => manifest.arch === options.arch && manifest.source.sha256 === source.sha256 && !manifest.prepared,
	);
	if (existing) return { ...existing, reused: true };
	if (options.source.kind === "download" && !options.source.allowed) {
		throw new GoldenImageError(
			"network-not-allowed",
			`${recipe.name} is not baked yet and needs a download: ${source.url} (${(source.bytes / 1e6).toFixed(0)} MB)`,
		);
	}

	await mkdir(options.storeDir, { recursive: true, mode: 0o700 });
	const staging = join(options.storeDir, `.staging-${randomUUID()}`);
	await mkdir(staging, { mode: 0o700 });
	try {
		const sourcePath = join(staging, "source");
		if (options.source.kind === "download") {
			options.onStep?.(`downloading ${source.url}`);
			await download(source, sourcePath, options);
		} else {
			if (!(await lstat(options.source.path)).isFile()) {
				throw new GoldenImageError("source-mismatch", `${options.source.path} is not a regular file`);
			}
			// A private clone, so the bytes that are checked are the bytes that are converted.
			await copyFile(options.source.path, sourcePath, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
		}

		const diskPath = join(staging, "disk.raw");
		let disk: { bytes: number; sha256: string };
		const input = await open(sourcePath, "r");
		try {
			options.onStep?.("checking the source against the recipe");
			const actual = await hashFile(input, options.signal);
			if (actual.bytes !== source.bytes || actual.sha256 !== source.sha256) {
				throw new GoldenImageError(
					"source-mismatch",
					`source is not ${recipe.name} ${recipe.release} ${options.arch}: expected sha256 ${source.sha256} (${source.bytes} bytes), got ${actual.sha256} (${actual.bytes} bytes)`,
				);
			}
			const output = await open(diskPath, "wx+", 0o600);
			try {
				options.onStep?.("converting to a raw disk");
				await convertQcow2ToRaw(input, output, options.signal);
				await output.sync();
				options.onStep?.("hashing the golden disk");
				disk = await hashFile(output, options.signal);
			} finally {
				await output.close();
			}
		} finally {
			await input.close();
		}

		const manifest: GoldenImageManifest = {
			schemaVersion: 1,
			recipe: recipe.name,
			release: recipe.release,
			publisher: recipe.publisher,
			arch: options.arch,
			source: { ...source, obtained: options.source.kind, hashOrigin: recipe.hashOrigin },
			disk: { file: "disk.raw", ...disk },
			bakedAt: (options.now?.() ?? new Date()).toISOString(),
			bakedBy: { aidi: options.aidiVersion, node: process.version },
		};
		await writeFile(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
		await chmod(join(staging, "manifest.json"), 0o444);
		await chmod(diskPath, 0o444);
		await rm(sourcePath);
		const finalDir = join(options.storeDir, disk.sha256);
		await rename(staging, finalDir);
		return { diskPath: join(finalDir, "disk.raw"), manifest, reused: false };
	} catch (error) {
		if (error instanceof Qcow2Error) throw new GoldenImageError("unsupported-image", error.message);
		throw error;
	} finally {
		await rm(staging, { recursive: true, force: true });
	}
}
