import {
	backgroundAnsi,
	type Color,
	foregroundAnsi,
	indexedColor,
	isAppleTerminalSession,
	rgbColor,
	type TerminalColorMode,
} from "@aidi/tui";
import { theme } from "../theme/theme.ts";

/*
 * The Aïdi mark: the head of an Atlas Mountain Dog seen from the front, 8 cells wide and 3 lines tall.
 *
 * It draws only what every Aïdi shares and what survives at 8 × 6 pixels: half-dropped ears set obliquely (they fold
 * outward; the breed standard rejects permanently pricked ears), a broad flat skull, a head that narrows like a cone
 * to a blunt muzzle, and dark pigment on the eyes and nose. Coat colour varies across the breed, so the palette is a
 * brand choice (Atlas Tawny), not an identifying feature.
 */

/**
 * The mark, one character per pixel. Each terminal cell stacks two square pixels with half blocks, so these 6 pixel
 * rows render as 3 lines of 8 cells. To edit, keep every row 8 pixels wide and the number of rows even.
 *
 *   e  ear fold    c  coat    m  muzzle    p  pigment (eyes, nose)    .  terminal background
 */
// biome-ignore format: one row per line keeps the pixel grid editable
export const AIDI_LOGO_PIXELS = [
	"ee....ee",
	"ecccccce",
	".cpccpc.",
	"..cccc..",
	"..mppm..",
	"...mm...",
] as const;

/** Terminal cells per line. */
export const AIDI_LOGO_COLUMNS = AIDI_LOGO_PIXELS[0].length;

/** Terminal lines. */
export const AIDI_LOGO_ROWS = AIDI_LOGO_PIXELS.length / 2;

/**
 * Pixels drawn by the monochrome mark: only what is dark on the dog (ear folds, eyes, nose). With no filled coat, the
 * mark reads the same whether the terminal draws ink light on dark or dark on light.
 */
const MONOCHROME_INK: ReadonlySet<string> = new Set(["e", "p"]);

/** The mark for plain-text contexts (logs, docs, terminals without block glyphs): the same 8 × 3 footprint. */
const ASCII_LOGO_LINES = [",/'--'\\,", " \\o  o/ ", "  \\vv/  "] as const;

/** "Aïdi" in three parts so the ï can carry the brand tone. The ï is precomposed U+00EF, never i + U+0308. */
const WORDMARK_PARTS = ["A", "\u00ef", "di"] as const;

/** A brand tone: its truecolor value and the xterm-256 index chosen by eye for 256-color terminals. */
interface Tone {
	readonly hex: `#${string}`;
	readonly ansi256: number;
}

/** Values for dark and for light terminal backgrounds, so the head keeps its contrast on both. */
interface ToneSet {
	readonly onDark: Tone;
	readonly onLight: Tone;
}

/**
 * Atlas Tawny: a fawn coat, darker ear folds, a cream muzzle and near-black pigment. Each tone names its own 256-color
 * index because automatic quantization would turn the cream muzzle pink and the coat orange.
 */
const AIDI_PALETTE = {
	coat: { onDark: { hex: "#c69c6d", ansi256: 180 }, onLight: { hex: "#b3824f", ansi256: 137 } },
	ear: { onDark: { hex: "#8e6744", ansi256: 137 }, onLight: { hex: "#6b4a30", ansi256: 239 } },
	muzzle: { onDark: { hex: "#f2eadb", ansi256: 255 }, onLight: { hex: "#e5d5ba", ansi256: 223 } },
	pigment: { onDark: { hex: "#1e1713", ansi256: 234 }, onLight: { hex: "#1e1713", ansi256: 234 } },
	wordmarkAccent: { onDark: { hex: "#c69c6d", ansi256: 180 }, onLight: { hex: "#8a5f38", ansi256: 94 } },
} as const satisfies Record<string, ToneSet>;

type ToneName = keyof typeof AIDI_PALETTE;

/** The tone each pixel key paints. Keys not listed (".") leave the terminal background showing. */
const PIXEL_TONES: Readonly<Partial<Record<string, ToneName>>> = { e: "ear", c: "coat", m: "muzzle", p: "pigment" };

/** Half-block glyphs indexed by (upper pixel drawn ? 2 : 0) + (lower pixel drawn ? 1 : 0). */
const HALF_BLOCKS = [" ", "▄", "▀", "█"] as const;

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";

/** NO_COLOR (https://no-color.org): any non-empty value turns the brand colors off. */
function colorsDisabled(): boolean {
	const value = process.env.NO_COLOR;
	return value !== undefined && value !== "";
}

/** The tone for the current theme's background. */
function currentTone(name: ToneName): Tone {
	const tones: ToneSet = AIDI_PALETTE[name];
	return theme.appearance === "light" ? tones.onLight : tones.onDark;
}

/** A tone as a color for the terminal's color mode: 24-bit in truecolor terminals, its chosen index otherwise. */
function toneColor(tone: Tone, mode: TerminalColorMode): Color {
	if (mode !== "truecolor") return indexedColor(tone.ansi256);
	const value = Number.parseInt(tone.hex.slice(1), 16);
	return rgbColor((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
}

/** The pixel rows paired into terminal lines: [upper pixel row, lower pixel row]. */
function pixelRowPairs(): Array<readonly [string, string]> {
	const pairs: Array<readonly [string, string]> = [];
	for (let row = 0; row < AIDI_LOGO_PIXELS.length; row += 2) {
		pairs.push([AIDI_LOGO_PIXELS[row], AIDI_LOGO_PIXELS[row + 1]]);
	}
	return pairs;
}

/**
 * The colored mark: 3 lines of exactly 8 cells. Neighboring cells with the same colors share one escape sequence, and
 * every colored region ends with a reset, so nothing bleeds into the text that follows or into empty cells.
 */
export function aidiLogoLines(): readonly string[] {
	if (colorsDisabled()) return aidiMonochromeLogoLines();
	const mode = theme.getColorMode();
	const foreground = (name: ToneName) => foregroundAnsi(toneColor(currentTone(name), mode), mode);
	const background = (name: ToneName) => backgroundAnsi(toneColor(currentTone(name), mode), mode);

	return pixelRowPairs().map(([upperRow, lowerRow]) => {
		let line = "";
		let openStyle = "";
		for (let column = 0; column < AIDI_LOGO_COLUMNS; column++) {
			const upper = PIXEL_TONES[upperRow[column]];
			const lower = PIXEL_TONES[lowerRow[column]];
			const tone = upper ?? lower;
			let glyph: string = HALF_BLOCKS[(upper ? 2 : 0) + (lower ? 1 : 0)];
			let style = "";
			if (upper && lower && upper !== lower) {
				// Two tones in one cell: the upper half is the glyph, the lower half is the cell background.
				style = foreground(upper) + background(lower);
				glyph = "▀";
			} else if (tone) {
				style = foreground(tone);
			}
			if (style !== openStyle) {
				if (openStyle !== "") line += RESET;
				line += style;
				openStyle = style;
			}
			line += glyph;
		}
		return openStyle === "" ? line : line + RESET;
	});
}

/** The mark without color or escape sequences: ear folds, eyes and nose in the terminal's own foreground. */
export function aidiMonochromeLogoLines(): readonly string[] {
	return pixelRowPairs().map(([upperRow, lowerRow]) => {
		let line = "";
		for (let column = 0; column < AIDI_LOGO_COLUMNS; column++) {
			const upper = MONOCHROME_INK.has(upperRow[column]);
			const lower = MONOCHROME_INK.has(lowerRow[column]);
			line += HALF_BLOCKS[(upper ? 2 : 0) + (lower ? 1 : 0)];
		}
		return line;
	});
}

/** The mark in printable ASCII only, for logs and terminals without Unicode block glyphs. */
export function aidiAsciiLogoLines(): readonly string[] {
	return ASCII_LOGO_LINES;
}

/**
 * Whether the terminal draws the block mark faithfully. Apple Terminal draws block glyphs from the font, which leaves
 * gaps between rows and misaligns the half blocks, so it gets the wordmark instead; so does TERM=dumb.
 */
export function supportsAidiLogo(): boolean {
	if (isAppleTerminalSession()) return false;
	return process.env.TERM !== "dumb";
}

/**
 * "Aïdi" in bold, in the terminal's own foreground, with the ï in the brand tone: its two dots echo the mark's eyes.
 * Used beside the mark and, on its own, where the mark is not drawn.
 */
export function aidiWordmark(): string {
	const [initial, diaeresis, rest] = WORDMARK_PARTS;
	if (colorsDisabled()) return `${BOLD}${initial}${diaeresis}${rest}${RESET}`;
	const mode = theme.getColorMode();
	const accent = foregroundAnsi(toneColor(currentTone("wordmarkAccent"), mode), mode);
	return `${BOLD}${initial}${RESET}${BOLD}${accent}${diaeresis}${RESET}${BOLD}${rest}${RESET}`;
}
