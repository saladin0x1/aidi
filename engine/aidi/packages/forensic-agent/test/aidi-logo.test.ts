import { resetCapabilitiesCache, setCapabilities, visibleWidth } from "@aidi/tui";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AIDI_LOGO_COLUMNS,
	AIDI_LOGO_PIXELS,
	AIDI_LOGO_ROWS,
	aidiAsciiLogoLines,
	aidiLogoLines,
	aidiMonochromeLogoLines,
	aidiWordmark,
	supportsAidiLogo,
} from "../src/modes/interactive/components/aidi-logo.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

interface SgrState {
	fg: string | undefined;
	bg: string | undefined;
	attributes: Set<number>;
}

const SGR = /\x1b\[([0-9;]*)m/y;

function applySgr(state: SgrState, parameters: string): void {
	const codes = parameters === "" ? [0] : parameters.split(";").map(Number);
	for (let index = 0; index < codes.length; index++) {
		const code = codes[index];
		if (code === 0) {
			state.fg = undefined;
			state.bg = undefined;
			state.attributes.clear();
		} else if (code === 38 || code === 48) {
			const length = codes[index + 1] === 2 ? 4 : 2;
			const value = codes.slice(index + 1, index + 1 + length).join(";");
			if (code === 38) state.fg = value;
			else state.bg = value;
			index += length;
		} else if (code === 39) state.fg = undefined;
		else if (code === 49) state.bg = undefined;
		else if (code === 22) {
			state.attributes.delete(1);
			state.attributes.delete(2);
		} else state.attributes.add(code);
	}
}

/** Walk a line like a terminal: apply every SGR sequence and record the colors behind each visible character. */
function walk(line: string) {
	const state: SgrState = { fg: undefined, bg: undefined, attributes: new Set() };
	const cells: Array<{ char: string; fg: string | undefined; bg: string | undefined }> = [];
	const unexpected: string[] = [];
	let index = 0;
	while (index < line.length) {
		if (line[index] === "\x1b") {
			SGR.lastIndex = index;
			const match = SGR.exec(line);
			if (match) {
				applySgr(state, match[1]);
				index = SGR.lastIndex;
			} else {
				unexpected.push(line.slice(index, index + 6));
				index++;
			}
			continue;
		}
		const char = String.fromCodePoint(line.codePointAt(index)!);
		cells.push({ char, fg: state.fg, bg: state.bg });
		index += char.length;
	}
	return { cells, end: state, unexpected };
}

const TERMINALS = [
	{ name: "truecolor on dark", trueColor: true, appearance: "dark" },
	{ name: "truecolor on light", trueColor: true, appearance: "light" },
	{ name: "256 colors on dark", trueColor: false, appearance: "dark" },
	{ name: "256 colors on light", trueColor: false, appearance: "light" },
] as const;

afterEach(() => {
	vi.unstubAllEnvs();
});

afterAll(() => {
	resetCapabilitiesCache();
});

describe.each(TERMINALS)("Aïdi mark, $name", ({ trueColor, appearance }) => {
	beforeEach(() => {
		vi.stubEnv("NO_COLOR", "");
		setCapabilities({ images: null, trueColor, hyperlinks: false });
		initTheme(appearance);
	});

	it("renders lines of equal visible width", () => {
		const lines = aidiLogoLines();
		expect(lines).toHaveLength(AIDI_LOGO_ROWS);
		for (const line of lines) expect(visibleWidth(line)).toBe(AIDI_LOGO_COLUMNS);
	});

	it("closes every colored region, so nothing bleeds into empty cells or the text that follows", () => {
		for (const line of aidiLogoLines()) {
			const { cells, end, unexpected } = walk(`${line} v1.0`);
			expect(unexpected).toEqual([]);
			expect(end).toEqual({ fg: undefined, bg: undefined, attributes: new Set() });
			for (const cell of cells.filter((cell) => cell.char === " ")) expect(cell.bg).toBeUndefined();
			for (const cell of cells.slice(AIDI_LOGO_COLUMNS))
				expect(cell).toMatchObject({ fg: undefined, bg: undefined });
		}
	});

	it("uses the terminal's color mode", () => {
		const output = aidiLogoLines().join("\n");
		expect(output).toContain(trueColor ? "\x1b[38;2;" : "\x1b[38;5;");
		expect(output).not.toContain(trueColor ? "\x1b[38;5;" : "\x1b[38;2;");
	});

	it("spells the wordmark Aïdi with a precomposed ï and resets after it", () => {
		const { cells, end, unexpected } = walk(aidiWordmark());
		const text = cells.map((cell) => cell.char).join("");
		expect(text).toBe("Aïdi");
		expect(text).not.toMatch(/\p{M}/u);
		expect(unexpected).toEqual([]);
		expect(end).toEqual({ fg: undefined, bg: undefined, attributes: new Set() });
	});
});

describe("Aïdi fallbacks", () => {
	it("keeps the pixel source rectangular and made of known keys", () => {
		expect(AIDI_LOGO_PIXELS.length % 2).toBe(0);
		for (const row of AIDI_LOGO_PIXELS) expect(row).toMatch(new RegExp(`^[.ecmp]{${AIDI_LOGO_COLUMNS}}$`));
	});

	it("draws the monochrome mark as plain text of the same size", () => {
		const lines = aidiMonochromeLogoLines();
		expect(lines).toHaveLength(AIDI_LOGO_ROWS);
		for (const line of lines) {
			expect(line).toMatch(/^[ ▀▄█]+$/);
			expect(visibleWidth(line)).toBe(AIDI_LOGO_COLUMNS);
		}
	});

	it("draws the ASCII mark in printable ASCII of the same size", () => {
		const lines = aidiAsciiLogoLines();
		expect(lines).toHaveLength(AIDI_LOGO_ROWS);
		for (const line of lines) expect(line).toMatch(new RegExp(`^[\\x20-\\x7e]{${AIDI_LOGO_COLUMNS}}$`));
	});

	it("turns brand colors off when NO_COLOR is set", () => {
		vi.stubEnv("NO_COLOR", "1");
		expect(aidiLogoLines()).toEqual(aidiMonochromeLogoLines());
		expect(aidiWordmark()).not.toMatch(/\x1b\[[34]8;/);
	});

	it("shows the wordmark instead of the mark when TERM=dumb", () => {
		vi.stubEnv("TERM", "dumb");
		expect(supportsAidiLogo()).toBe(false);
	});

	it.runIf(process.platform === "darwin")("shows the wordmark instead of the mark in Apple Terminal", () => {
		vi.stubEnv("TERM_PROGRAM", "Apple_Terminal");
		expect(supportsAidiLogo()).toBe(false);
	});
});
