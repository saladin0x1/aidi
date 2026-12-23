import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type BakeOptions, ensureGoldenImage, listGoldenImages, parseImageRecipe } from "../src/golden-image.ts";

const CLUSTER = 65536;
const DATA_OFFSET = 4 * CLUSTER;
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A qcow2 with, in order: a plain, a compressed, an unallocated, a zero-flagged, and a half (final) cluster. */
function qcow2(): { image: Buffer; raw: Buffer } {
	const plain = Buffer.alloc(CLUSTER, "plain");
	const packed = Buffer.alloc(CLUSTER, "compressed ");
	const last = Buffer.alloc(CLUSTER, "last");
	const virtual = 4 * CLUSTER + CLUSTER / 2;
	const deflated = deflateRawSync(packed, { windowBits: 12 });
	const packedAt = 6 * CLUSTER + 100; // not sector-aligned, and it ends the file
	const image = Buffer.alloc(packedAt + deflated.length);
	image.writeUInt32BE(0x514649fb, 0);
	image.writeUInt32BE(3, 4);
	image.writeUInt32BE(16, 20);
	image.writeBigUInt64BE(BigInt(virtual), 24);
	image.writeUInt32BE(1, 36);
	image.writeBigUInt64BE(BigInt(2 * CLUSTER), 40);
	image.writeUInt32BE(4, 96);
	image.writeUInt32BE(104, 100);
	const copied = 1n << 63n;
	image.writeBigUInt64BE(copied | BigInt(3 * CLUSTER), 2 * CLUSTER);
	const sectors = Math.ceil(((packedAt % 512) + deflated.length) / 512) - 1;
	const l2 = [
		copied | BigInt(DATA_OFFSET),
		(1n << 62n) | (BigInt(sectors) << 54n) | BigInt(packedAt),
		0n,
		copied | BigInt(DATA_OFFSET) | 1n,
		copied | BigInt(5 * CLUSTER),
	];
	l2.forEach((entry, i) => image.writeBigUInt64BE(entry, 3 * CLUSTER + i * 8));
	plain.copy(image, DATA_OFFSET);
	last.copy(image, 5 * CLUSTER);
	deflated.copy(image, packedAt);
	const raw = Buffer.concat([plain, packed, Buffer.alloc(2 * CLUSTER), last.subarray(0, CLUSTER / 2)]);
	return { image, raw };
}

const recipeFor = (image: Buffer) => ({
	schemaVersion: 1,
	name: "test",
	publisher: "nobody",
	release: "1",
	hashOrigin: "computed by this test",
	sources: { x86_64: { url: "https://images.invalid/test.img", format: "qcow2", bytes: image.length, sha256: sha256(image) } },
});

let dir: string;
let storeDir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "aidi-golden-"));
	storeDir = join(dir, "images");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function options(source: BakeOptions["source"], extra: Partial<BakeOptions> = {}): BakeOptions {
	return {
		storeDir, arch: "x86_64", source, aidiVersion: "0", now: () => new Date(0),
		fetch: () => Promise.reject(new Error("unexpected network access")), ...extra,
	};
}
function localFile(data: Buffer): BakeOptions["source"] {
	const path = join(dir, "source.img");
	writeFileSync(path, data);
	return { kind: "local-file", path };
}
const respond = (body: Buffer | null, init?: ResponseInit) => (async () => new Response(body && new Uint8Array(body), init)) as typeof fetch;

describe("golden images", () => {
	test("bakes a read-only raw disk with provenance, then reuses it without a source", async () => {
		const { image, raw } = qcow2();
		const recipe = parseImageRecipe(recipeFor(image));
		const baked = await ensureGoldenImage(recipe, options(localFile(image)));
		expect(readFileSync(baked.diskPath).equals(raw)).toBe(true);
		expect(baked.manifest.disk).toEqual({ file: "disk.raw", bytes: raw.length, sha256: sha256(raw) });
		expect(baked.manifest.source).toMatchObject({ sha256: sha256(image), obtained: "local-file" });
		expect(statSync(baked.diskPath).mode & 0o222).toBe(0);
		expect(readdirSync(storeDir)).toEqual([sha256(raw)]);
		expect(readdirSync(join(storeDir, sha256(raw))).sort()).toEqual(["disk.raw", "manifest.json"]);

		const again = await ensureGoldenImage(recipe, options({ kind: "download", allowed: false }));
		expect(again).toEqual({ ...baked, reused: true });
	});

	test("downloads only when allowed", async () => {
		const { image, raw } = qcow2();
		const recipe = parseImageRecipe(recipeFor(image));
		await expect(ensureGoldenImage(recipe, options({ kind: "download", allowed: false }))).rejects.toMatchObject({
			code: "network-not-allowed",
		});
		expect(existsSync(storeDir)).toBe(false);
		const baked = await ensureGoldenImage(recipe, options({ kind: "download", allowed: true }, { fetch: respond(image) }));
		expect(baked.manifest.disk.sha256).toBe(sha256(raw));
	});

	test.each([
		["a redirect", respond(null, { status: 302, headers: { location: "http://archive.invalid/" } }), "download-failed"],
		["an oversized body", respond(Buffer.concat([qcow2().image, Buffer.alloc(1)])), "source-mismatch"],
		["a truncated body", respond(qcow2().image.subarray(0, 1000)), "source-mismatch"],
	])("refuses %s and leaves nothing behind", async (_name, fetch, code) => {
		const recipe = parseImageRecipe(recipeFor(qcow2().image));
		await expect(ensureGoldenImage(recipe, options({ kind: "download", allowed: true }, { fetch }))).rejects.toMatchObject({ code });
		expect(readdirSync(storeDir)).toEqual([]);
	});

	test("gives up on a stalled download", async () => {
		const fetch = ((_url: string, init: RequestInit) =>
			new Promise((_resolve, reject) => {
				init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
			})) as unknown as typeof globalThis.fetch;
		const recipe = parseImageRecipe(recipeFor(qcow2().image));
		await expect(
			ensureGoldenImage(recipe, options({ kind: "download", allowed: true }, { fetch, stallMs: 20 })),
		).rejects.toMatchObject({ code: "download-failed", message: expect.stringContaining("no data for 20 ms") });
	});

	test("refuses changed bytes and symbolic links", async () => {
		const { image } = qcow2();
		const recipe = parseImageRecipe(recipeFor(image));
		const changed = Buffer.from(image);
		changed[DATA_OFFSET] = 0;
		await expect(ensureGoldenImage(recipe, options(localFile(changed)))).rejects.toMatchObject({ code: "source-mismatch" });
		const link = join(dir, "link");
		symlinkSync(join(dir, "source.img"), link);
		await expect(ensureGoldenImage(recipe, options({ kind: "local-file", path: link }))).rejects.toMatchObject({
			code: "source-mismatch",
		});
	});

	test.each<[string, (image: Buffer) => void]>([
		["bad magic", (b) => b.writeUInt32BE(0, 0)],
		["a backing file", (b) => b.writeBigUInt64BE(1n, 8)],
		["encryption", (b) => b.writeUInt32BE(1, 32)],
		["snapshots", (b) => b.writeUInt32BE(1, 60)],
		["incompatible features", (b) => b.writeBigUInt64BE(4n, 72)],
		["a huge virtual size", (b) => b.writeBigUInt64BE(1n << 60n, 24)],
		["an L1 table outside the file", (b) => b.writeBigUInt64BE(1n << 50n, 40)],
		["a data cluster outside the file", (b) => b.writeBigUInt64BE(1n << 40n, 3 * CLUSTER)],
		["a corrupt compressed cluster", (b) => b.fill(0xff, 6 * CLUSTER + 100)],
	])("refuses a pinned qcow2 with %s", async (_name, damage) => {
		const { image } = qcow2();
		damage(image);
		await expect(ensureGoldenImage(parseImageRecipe(recipeFor(image)), options(localFile(image)))).rejects.toMatchObject({
			code: "unsupported-image",
		});
		expect(readdirSync(storeDir)).toEqual([]);
	});

	test("reports a store entry that became writable", async () => {
		const { image } = qcow2();
		const baked = await ensureGoldenImage(parseImageRecipe(recipeFor(image)), options(localFile(image)));
		chmodSync(baked.diskPath, 0o644);
		await expect(listGoldenImages(storeDir)).rejects.toMatchObject({ code: "damaged-store" });
	});

	test("rejects recipes that are not https, not pinned, or carry unknown members", () => {
		const good = recipeFor(qcow2().image);
		const withSource = (change: object) => ({ ...good, sources: { x86_64: { ...good.sources.x86_64, ...change } } });
		for (const bad of [withSource({ url: "http://images.invalid/a" }), withSource({ sha256: "" }), { ...good, script: "x" }]) {
			expect(() => parseImageRecipe(bad)).toThrow(expect.objectContaining({ code: "invalid-recipe" }));
		}
	});
});
