/**
 * Hashing: the hash-before-analysis gate.
 *
 * Reading for hashing is the only contact with the original file; it is
 * never modified. Streams so multi-gigabyte images never load into memory.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { statSync } from "node:fs";
import type { Hashes } from "@aidi/core";
import { CliError } from "./cli-error.ts";

export interface HashedFile {
	readonly hashes: Hashes;
	readonly sizeBytes: number;
}

export async function hashFile(path: string): Promise<HashedFile> {
	let stats;
	try {
		stats = statSync(path);
	} catch {
		throw new CliError(`no such file: ${path}`);
	}
	if (!stats.isFile()) {
		throw new CliError(`not a regular file: ${path}`);
	}

	const sha256 = createHash("sha256");
	const md5 = createHash("md5");
	const sha1 = createHash("sha1");
	await new Promise<void>((resolvePromise, reject) => {
		const stream = createReadStream(path);
		stream.on("data", (chunk: string | Buffer) => {
			const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			sha256.update(bytes);
			md5.update(bytes);
			sha1.update(bytes);
		});
		stream.on("error", reject);
		stream.on("end", () => resolvePromise());
	});

	return {
		hashes: {
			sha256: sha256.digest("hex"),
			md5: md5.digest("hex"),
			sha1: sha1.digest("hex"),
		},
		sizeBytes: stats.size,
	};
}
