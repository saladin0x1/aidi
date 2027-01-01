import { setKeybindings, type TuiMouseEvent } from "@aidi/tui";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { ExtensionSelectorComponent } from "../src/modes/interactive/components/extension-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// The approval prompt caps a long command to this many visible lines (CODE_WINDOW in extension-selector.ts).
// PageUp/PageDown move by CODE_WINDOW - 2.
const CODE_WINDOW = 12;
const OPTIONS = ["Approve this run", "Deny"] as const;

/** A command whose lines are tagged cmd-line-00..NN so the visible window is easy to read back. */
function command(lineCount: number): string {
	return Array.from({ length: lineCount }, (_, i) => `cmd-line-${String(i).padStart(2, "0")}`).join("\n");
}

function makeSelector(code: string): ExtensionSelectorComponent {
	return new ExtensionSelectorComponent(
		"Run this command?",
		[...OPTIONS],
		() => {},
		() => {},
		{ code },
	);
}

function lines(selector: ExtensionSelectorComponent, width = 80): string[] {
	return stripAnsi(selector.render(width).join("\n")).split("\n");
}

/** The cmd-line-NN tags visible in render order; continuation rows (no tag) are ignored. */
function codeTags(out: string[]): string[] {
	return out.map((l) => l.match(/cmd-line-\d+/)?.[0]).filter((t): t is string => t !== undefined);
}

function wheel(delta: number): TuiMouseEvent {
	return {
		type: "wheel",
		button: "none",
		x: 2,
		y: 3,
		screenX: 2,
		screenY: 3,
		width: 80,
		height: 40,
		shift: false,
		alt: false,
		ctrl: false,
		wheelDelta: delta,
	};
}

describe("extension selector long-command coverage", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	// Windowing: a long command is capped to CODE_WINDOW visible lines with a scroll indicator, so the
	// options below it are never pushed off-screen.
	it("windows a long command and keeps the options visible", () => {
		const out = lines(makeSelector(command(30)));
		expect(codeTags(out)).toEqual(
			Array.from({ length: CODE_WINDOW }, (_, i) => `cmd-line-${String(i).padStart(2, "0")}`),
		);
		expect(out.join("\n")).toContain("(1-12/30, scroll for more)");
		for (const option of OPTIONS) expect(out.join("\n")).toContain(option);
	});

	// The command's length beyond the window must not change the prompt's height: that is what keeps the
	// options on screen no matter how long the command is.
	it("keeps a constant height as the command grows past the window", () => {
		const shortBlock = lines(makeSelector(command(30))).length;
		const hugeBlock = lines(makeSelector(command(200))).length;
		expect(hugeBlock).toBe(shortBlock);
	});

	// B34 regression: the strips stack with no blank row between them (one contiguous block), not 2N rows.
	it("renders the code strips as a contiguous block", () => {
		const out = lines(makeSelector(command(30)));
		const rows = out.map((l, i) => (/cmd-line-\d+/.test(l) ? i : -1)).filter((i) => i >= 0);
		expect(rows).toHaveLength(CODE_WINDOW);
		expect(rows[rows.length - 1] - rows[0]).toBe(CODE_WINDOW - 1);
	});

	it("does not window or indicate a command that fits", () => {
		const out = lines(makeSelector(command(5)));
		expect(codeTags(out)).toHaveLength(5);
		expect(out.join("\n")).not.toContain("scroll for more");
	});

	// B33 regression: a command line wider than the strip wraps with a hanging indent, so continuation rows line
	// up under the code, not back under the gutter.
	it("wraps a wide command line with a hanging indent", () => {
		const out = lines(makeSelector("X".repeat(90)), 40).filter((l) => l.includes("X"));
		expect(out.length).toBeGreaterThan(1); // the line wrapped
		const codeCol = out[0].indexOf("X");
		expect(codeCol).toBeGreaterThan(2); // the code starts past the gutter, not at column 0
		for (const cont of out.slice(1)) {
			expect(cont.indexOf("X")).toBe(codeCol); // each continuation aligns under the code
			expect(cont.slice(0, codeCol).trim()).toBe(""); // only whitespace under the gutter, no stray line number
		}
	});

	// Bug 2: the wheel scrolls the command window and is consumed, so the chat transcript behind the prompt
	// does not scroll instead.
	it("scrolls the command window on the wheel and consumes the event", () => {
		const selector = makeSelector(command(30));
		expect(selector.handleMouse(wheel(5))?.handled).toBe(true);
		const out = lines(selector);
		expect(codeTags(out)[0]).toBe("cmd-line-05");
		expect(out.join("\n")).toContain("(6-17/30, scroll for more)");
	});

	it("clamps the window at both ends but still consumes the wheel", () => {
		const selector = makeSelector(command(30));
		expect(selector.handleMouse(wheel(-100))?.handled).toBe(true);
		expect(codeTags(lines(selector))[0]).toBe("cmd-line-00");
		expect(selector.handleMouse(wheel(100))?.handled).toBe(true);
		const out = lines(selector);
		// maxOffset = 30 - CODE_WINDOW = 18, so the last window is lines 19..30.
		expect(out.join("\n")).toContain("(19-30/30, scroll for more)");
		expect(codeTags(out).at(-1)).toBe("cmd-line-29");
	});

	it("lets the wheel fall through when the command fits", () => {
		const selector = makeSelector(command(5));
		lines(selector);
		expect(selector.handleMouse(wheel(3))).toBeFalsy();
	});

	it("scrolls the window with PageDown and PageUp", () => {
		const selector = makeSelector(command(30));
		selector.handleInput("\x1b[6~"); // PageDown: step = CODE_WINDOW - 2 = 10
		expect(lines(selector).join("\n")).toContain("(11-22/30, scroll for more)");
		selector.handleInput("\x1b[5~"); // PageUp
		expect(lines(selector).join("\n")).toContain("(1-12/30, scroll for more)");
	});

	// Coverage across terminal widths: the window cap and the options hold at every size.
	it("holds the window cap and options across widths", () => {
		for (const width of [40, 60, 80, 120, 200]) {
			const out = lines(makeSelector(command(30)), width);
			expect(codeTags(out).length).toBeLessThanOrEqual(CODE_WINDOW);
			for (const option of OPTIONS) expect(out.join("\n")).toContain(option);
		}
	});
});
