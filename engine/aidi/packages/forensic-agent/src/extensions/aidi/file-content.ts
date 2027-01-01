/**
 * Turns untrusted file text into readable, syntax-highlighted lines for display in
 * a pane (the plan-review pane, B32). The content may be evidence, guest output, or
 * an agent-written plan, so every line is stripped of terminal escapes and control
 * characters before any colour is applied. Nothing here executes the file.
 */
import { extname } from "node:path";
import { highlightCode } from "../../modes/interactive/theme/theme.ts";

/** Reading, not bulk transfer: callers should refuse anything larger. */
export const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 8000;

/** Maps a file extension to a highlight language; unknown extensions render plain. */
function languageOf(path: string): string | undefined {
	const ext = extname(path).toLowerCase();
	const map: Record<string, string> = {
		".ts": "typescript",
		".tsx": "typescript",
		".mts": "typescript",
		".cts": "typescript",
		".js": "javascript",
		".jsx": "javascript",
		".mjs": "javascript",
		".cjs": "javascript",
		".json": "json",
		".md": "markdown",
		".markdown": "markdown",
		".py": "python",
		".sh": "bash",
		".zsh": "bash",
		".bash": "bash",
		".go": "go",
		".rs": "rust",
		".c": "c",
		".h": "c",
		".cc": "cpp",
		".cpp": "cpp",
		".hpp": "cpp",
		".swift": "swift",
		".yaml": "yaml",
		".yml": "yaml",
		".toml": "ini",
		".html": "html",
		".css": "css",
	};
	return map[ext];
}

/** Removes terminal escapes, control characters, and tabs, keeping the text readable. */
function sanitizeLine(line: string): string {
	return line
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-_]/g, "")
		.replace(/\t/g, "  ")
		.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

/** Sanitizes raw file text, caps the line count, and applies syntax colour. */
export function renderFileLines(raw: string, path: string): { lines: string[]; truncated: boolean } {
	const all = raw.split("\n");
	const truncated = all.length > MAX_LINES;
	const safe = (truncated ? all.slice(0, MAX_LINES) : all).map(sanitizeLine);
	const lang = languageOf(path);
	const lines = lang ? highlightCode(safe.join("\n"), lang) : safe;
	// highlightCode returns one entry per input line; fall back to the sanitized text if it disagrees.
	return { lines: lines.length === safe.length ? lines : safe, truncated };
}
