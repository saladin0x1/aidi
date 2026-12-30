/**
 * The little markup a report's sentences may use: `code`, **bold**, and
 * citations such as [R5] or [F1, R2]. Everything else is plain text.
 */

export interface InlineRun {
	readonly text: string;
	readonly code?: true;
	readonly bold?: true;
}

export interface InlineText {
	readonly runs: readonly InlineRun[];
	/** Labels in the order they first appear. */
	readonly cites: readonly string[];
}

const CITATION = /\s*\[((?:[RF][1-9]\d*)(?:\s*,\s*[RF][1-9]\d*)*)\]/g;

/**
 * Text from a hostile file can hold control characters, and marks that make a
 * line read backwards. Both would show the reader something that is not there.
 */
export function visible(text: string): string {
	return text
		.replace(/\r\n?/g, "\n")
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "\ufffd");
}

/** Splits a sentence. Citations inside `code` are text, not citations. */
export function parseInline(source: string): InlineText {
	const runs: InlineRun[] = [];
	const cites: string[] = [];
	const push = (text: string, code: boolean, bold: boolean) => {
		if (text.length > 0) runs.push({ text, ...(code ? { code: true as const } : {}), ...(bold ? { bold: true as const } : {}) });
	};
	let bold = false;
	visible(source)
		.split(/(`[^`]+`)/)
		.forEach((part, index) => {
			if (index % 2 === 1) return push(part.slice(1, -1), true, bold);
			const plain = part.replace(CITATION, (_all, labels: string) => {
				for (const label of labels.split(",").map((each) => each.trim())) {
					if (!cites.includes(label)) cites.push(label);
				}
				return "";
			});
			plain.split("**").forEach((piece, position) => {
				if (position > 0) bold = !bold;
				push(piece, false, bold);
			});
		});
	return { runs, cites };
}
