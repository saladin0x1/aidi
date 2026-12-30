/**
 * The picture of a file on the cover: one square for each piece, brighter where
 * the bytes are harder to compress. It comes from the bytes alone.
 */

export interface MapMark {
	readonly offset: number;
	readonly length: number;
	readonly label: string;
}

export interface ByteMap {
	readonly columns: number;
	readonly bytesPerSquare: number;
	/** From 0 (one byte repeated) to 1 (nothing repeats). */
	readonly squares: readonly number[];
	/** Positions in `squares` that a mark touches. */
	readonly marked: readonly number[];
}

const COLUMNS = 64;
const ROWS = 24;

function density(piece: Uint8Array): number {
	const counts = new Uint32Array(256);
	for (const byte of piece) counts[byte]!++;
	let bits = 0;
	for (const count of counts) {
		if (count > 0) bits -= (count / piece.length) * Math.log2(count / piece.length);
	}
	// A short piece cannot reach 8 bits, so it is measured against what it could reach.
	const most = Math.log2(Math.min(256, piece.length));
	return most > 0 ? Math.round((bits / most) * 100) / 100 : 0;
}

export function byteMap(bytes: Uint8Array, marks: readonly MapMark[] = []): ByteMap | undefined {
	if (bytes.length === 0) return undefined;
	const bytesPerSquare = Math.ceil(bytes.length / (COLUMNS * ROWS));
	const count = Math.ceil(bytes.length / bytesPerSquare);
	const squares: number[] = [];
	const marked: number[] = [];
	for (let square = 0; square < count; square++) {
		const start = square * bytesPerSquare;
		const end = Math.min(bytes.length, start + bytesPerSquare);
		squares.push(density(bytes.subarray(start, end)));
		if (marks.some(({ offset, length }) => offset < end && offset + length > start)) marked.push(square);
	}
	return { columns: COLUMNS, bytesPerSquare, squares, marked };
}
