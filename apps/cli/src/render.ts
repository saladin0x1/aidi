/** Small text rendering helpers: plain tables, byte sizes, truncation. */

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Renders a padded plain-text table; rows must match the header width. */
export function renderTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
	if (rows.length === 0) return "(none)";
	const widths = headers.map((header, index) =>
		Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0)),
	);
	const line = (cells: readonly string[]) =>
		cells.map((cell, index) => cell.padEnd(widths[index]!)).join("  ").trimEnd();
	return [line(headers), ...rows.map(line)].join("\n");
}
