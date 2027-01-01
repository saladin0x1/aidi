import { expect, test } from "vitest";
import { renderFileLines } from "../src/extensions/aidi/file-content.ts";

test("renderFileLines strips terminal escapes, control chars, and expands tabs", () => {
	const { lines, truncated } = renderFileLines("a\x1b[31mb\x07c\n\tx", "notes.txt");
	expect(truncated).toBe(false);
	expect(lines[0]).toContain("abc");
	expect(lines[0]).not.toMatch(/[\x1b\x07]/);
	expect(lines[1]).toBe("  x");
});

test("renderFileLines caps the line count and flags truncation", () => {
	const big = Array.from({ length: 9000 }, (_, i) => `line ${i}`).join("\n");
	const { lines, truncated } = renderFileLines(big, "big.txt");
	expect(truncated).toBe(true);
	expect(lines.length).toBe(8000);
});
