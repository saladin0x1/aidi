/**
 * Converts a standalone qcow2 image to a sparse raw disk.
 *
 * Virtualization.framework attaches raw disks only (ADR 0005), and Aïdi does
 * not install QEMU, so the conversion is done here. This reads only the plain
 * subset publishers ship: no backing file, encryption, snapshots, or
 * incompatible features. Anything else is refused, never approximated, and
 * every offset is checked against the file before it is read.
 */
import type { FileHandle } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

const MAGIC = 0x514649fb;
const OFFSET_MASK = 0x00fffffffffffe00n;
const COMPRESSED = 1n << 62n;
const MAX_VIRTUAL_BYTES = 64 * 1024 ** 3;

export class Qcow2Error extends Error {
	constructor(message: string) {
		super(message);
		this.name = "Qcow2Error";
	}
}

async function readExactly(file: FileHandle, offset: number, length: number): Promise<Buffer> {
	const buffer = Buffer.allocUnsafe(length);
	let done = 0;
	while (done < length) {
		const { bytesRead } = await file.read(buffer, done, length - done, offset + done);
		if (bytesRead === 0) throw new Qcow2Error("image is truncated");
		done += bytesRead;
	}
	return buffer;
}

async function writeFully(file: FileHandle, data: Buffer, offset: number): Promise<void> {
	let done = 0;
	while (done < data.length) {
		done += (await file.write(data, done, data.length - done, offset + done)).bytesWritten;
	}
}

/** Writes the image's contents to `target`, an empty file. Returns the raw size in bytes. */
export async function convertQcow2ToRaw(source: FileHandle, target: FileHandle, signal?: AbortSignal): Promise<number> {
	const fileBytes = (await source.stat()).size;
	const header = await readExactly(source, 0, 104);
	if (header.readUInt32BE(0) !== MAGIC) throw new Qcow2Error("not a qcow2 image");
	if (header.readUInt32BE(4) !== 3) throw new Qcow2Error(`unsupported qcow2 version ${header.readUInt32BE(4)}`);
	if (header.readBigUInt64BE(8) !== 0n) throw new Qcow2Error("image has a backing file");
	if (header.readUInt32BE(32) !== 0) throw new Qcow2Error("image is encrypted");
	if (header.readUInt32BE(60) !== 0) throw new Qcow2Error("image has internal snapshots");
	if (header.readBigUInt64BE(72) !== 0n) throw new Qcow2Error("image uses unsupported incompatible features");

	const clusterBits = header.readUInt32BE(20);
	if (clusterBits < 9 || clusterBits > 21) throw new Qcow2Error(`invalid cluster size (2^${clusterBits})`);
	const clusterBytes = 2 ** clusterBits;
	const virtualBytes = Number(header.readBigUInt64BE(24));
	if (virtualBytes === 0 || virtualBytes % 512 !== 0 || virtualBytes > MAX_VIRTUAL_BYTES) {
		throw new Qcow2Error(`unsupported virtual size ${virtualBytes}`);
	}
	const l2Entries = clusterBytes / 8;
	const l1Needed = Math.ceil(virtualBytes / (clusterBytes * l2Entries));
	if (header.readUInt32BE(36) < l1Needed) throw new Qcow2Error("L1 table is too small for the virtual size");

	const readAt = (offset: bigint, length: number, what: string): Promise<Buffer> => {
		if (offset + BigInt(length) > BigInt(fileBytes)) throw new Qcow2Error(`${what} lies outside the image`);
		return readExactly(source, Number(offset), length);
	};
	const clusterAt = (offset: bigint, what: string): Promise<Buffer> => {
		if (offset % BigInt(clusterBytes) !== 0n) throw new Qcow2Error(`${what} is not cluster-aligned`);
		return readAt(offset, clusterBytes, what);
	};

	// Compressed descriptor: the host offset in the low bits, then a count of extra 512-byte sectors.
	const offsetBits = BigInt(62 - (clusterBits - 8));
	const inflate = async (entry: bigint): Promise<Buffer> => {
		const offset = entry & ((1n << offsetBits) - 1n);
		const sectors = Number((entry & (COMPRESSED - 1n)) >> offsetBits) + 1;
		const available = BigInt(fileBytes) - offset;
		if (available <= 0n) throw new Qcow2Error("compressed cluster lies outside the image");
		// The last sector may run past the end of the file.
		const length = Math.min(sectors * 512 - Number(offset % 512n), Number(available));
		const packed = await readAt(offset, length, "compressed cluster");
		let data: Buffer;
		try {
			data = inflateRawSync(packed, { maxOutputLength: clusterBytes });
		} catch {
			throw new Qcow2Error("compressed cluster is corrupt");
		}
		if (data.length !== clusterBytes) throw new Qcow2Error("compressed cluster has the wrong size");
		return data;
	};

	await target.truncate(virtualBytes);
	const zeros = Buffer.alloc(clusterBytes);
	const l1 = await readAt(header.readBigUInt64BE(40), l1Needed * 8, "L1 table");
	for (let i = 0; i < l1Needed; i++) {
		const l2Offset = l1.readBigUInt64BE(i * 8) & OFFSET_MASK;
		if (l2Offset === 0n) continue;
		const l2 = await clusterAt(l2Offset, "L2 table");
		for (let j = 0; j < l2Entries; j++) {
			const position = (i * l2Entries + j) * clusterBytes;
			if (position >= virtualBytes) break;
			signal?.throwIfAborted();
			const entry = l2.readBigUInt64BE(j * 8);
			let data: Buffer;
			if ((entry & COMPRESSED) !== 0n) {
				data = await inflate(entry);
			} else {
				const offset = entry & OFFSET_MASK;
				// Bit 0 marks a cluster that reads as zeros even when it has storage.
				if ((entry & 1n) !== 0n || offset === 0n) continue;
				data = await clusterAt(offset, "data cluster");
			}
			// Unwritten ranges stay holes, which keeps the raw file sparse on APFS.
			if (!data.equals(zeros)) await writeFully(target, data.subarray(0, virtualBytes - position), position);
		}
	}
	return virtualBytes;
}
