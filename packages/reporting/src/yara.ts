/**
 * The YARA rule a report suggests (ADR 0018).
 *
 * The agent chooses the strings and says why. The rule's text is made here, so
 * it cannot have a mistake in its grammar, and every string is looked up in the
 * file it is said to be in. A rule that does not match its own file is refused.
 * YARA itself is not needed.
 */
import { visible } from "./inline.ts";

export interface YaraString {
	readonly name: string;
	/** Exactly one of the two. */
	readonly text?: string;
	/** Bytes such as `68 31 ?? 6F`, where `??` is any byte. */
	readonly hex?: string;
	/** Two bytes per character, as Windows programs store text. */
	readonly wide?: boolean;
	readonly why: string;
}

/** One form of the file: as it arrives, or unpacked. Matching one form is enough. */
export interface YaraVariant {
	readonly label: string;
	readonly file: string;
	/** How many of the strings must be there. */
	readonly need: number;
	readonly strings: readonly YaraString[];
}

export interface YaraDraft {
	readonly name: string;
	readonly description: string;
	readonly variants: readonly YaraVariant[];
}

export interface RuleFacts {
	readonly sha256: string;
	readonly author: string;
	readonly date: string;
}

const KEYWORDS = new Set(
	"all and any ascii at base64 base64wide condition contains endswith entrypoint false filesize for fullword global icontains iendswith iequals import in include int16 int16be int32 int32be int8 int8be istartswith matches meta nocase none not of or private rule startswith strings them true uint16 uint16be uint32 uint32be uint8 uint8be wide xor defined".split(
		" ",
	),
);
/** Shorter strings are in half of all programs. */
const LEAST_BYTES = 6;
const MIB = 1024 ** 2;

interface Pattern {
	/** -1 stands for any byte. */
	readonly bytes: readonly number[];
}

function patternOf({ text, hex, wide }: YaraString): Pattern | undefined {
	if (hex !== undefined) {
		const pairs = hex.replace(/[{}]/g, " ").trim().split(/\s+/);
		if (!pairs.every((pair) => /^([0-9a-f]{2}|\?\?)$/i.test(pair))) return undefined;
		return { bytes: pairs.map((pair) => (pair === "??" ? -1 : Number.parseInt(pair, 16))) };
	}
	const bytes = [...Buffer.from(text ?? "", "utf8")];
	return { bytes: wide ? bytes.flatMap((byte) => [byte, 0]) : bytes };
}

/** Looks for the longest part without `??` first, which is what makes this fast. */
function isIn({ bytes }: Pattern, file: Buffer): boolean {
	let best = { start: 0, length: 0 };
	for (let start = 0; start < bytes.length; start++) {
		let end = start;
		while (end < bytes.length && bytes[end] !== -1) end++;
		if (end - start > best.length) best = { start, length: end - start };
		start = end;
	}
	const fixed = Buffer.from(bytes.slice(best.start, best.start + best.length));
	for (let at = file.indexOf(fixed); at !== -1; at = file.indexOf(fixed, at + 1)) {
		const first = at - best.start;
		if (first < 0 || first + bytes.length > file.length) continue;
		if (bytes.every((byte, index) => byte === -1 || file[first + index] === byte)) return true;
	}
	return false;
}

const bufferOf = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The first bytes that say what kind of file it is, as a condition and as a test. */
const KINDS = [
	{ condition: "uint32(0) == 0x464C457F", is: (file: Buffer) => file.subarray(0, 4).toString("latin1") === "\x7fELF" },
	{ condition: "uint16(0) == 0x5A4D", is: (file: Buffer) => file.subarray(0, 2).toString("latin1") === "MZ" },
];

export interface CheckedRule {
	readonly text: string;
	matches(file: Uint8Array): boolean;
}

/** Plain characters only: other programs read the rule, and not all of them read UTF-8. */
function ascii(text: string): string {
	return visible(text)
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/[\u201c\u201d]/g, '"')
		.replace(/[\u2013\u2014]/g, "-")
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/\s+/g, " ")
		.replace(/[^ -~]/g, "?")
		.trim();
}

const quoted = (text: string) => `"${text.replace(/["\\]/g, "\\$&")}"`;

function stringText({ text, hex, wide }: YaraString): string {
	if (hex !== undefined) return `{ ${hex.replace(/[{}]/g, " ").trim().split(/\s+/).join(" ").toUpperCase()} }`;
	const escaped = [...Buffer.from(text ?? "", "utf8")]
		.map((byte) => {
			const character = String.fromCharCode(byte);
			if (character === '"' || character === "\\") return `\\${character}`;
			return byte >= 0x20 && byte < 0x7f ? character : `\\x${byte.toString(16).padStart(2, "0")}`;
		})
		.join("")
		// Still the same bytes to YARA, but no longer an address that a PDF reader would open.
		.replaceAll("://", "\\x3a//");
	return `"${escaped}" ${wide ? "wide" : "ascii"}`;
}

/**
 * Checks a suggested rule against the files it names, and writes it. `fileOf`
 * returns the bytes of a file of the case. Problems are for the agent to fix.
 */
export function checkRule(
	draft: YaraDraft,
	facts: RuleFacts,
	fileOf: (name: string) => Uint8Array,
): { readonly rule?: CheckedRule; readonly problems: readonly string[] } {
	const problems: string[] = [];
	if (!/^[A-Za-z_][A-Za-z0-9_]{2,99}$/.test(draft.name) || KEYWORDS.has(draft.name)) {
		problems.push("yara.name must be a word of letters, digits, and _, such as Linux_AllBark_Ransom");
	}
	const files: Buffer[] = [];
	const variants = draft.variants.map((variant, index) => {
		const at = `yara.variants[${index}]`;
		const letter = String.fromCharCode(97 + index);
		let file: Buffer | undefined;
		try {
			file = bufferOf(fileOf(variant.file));
			files.push(file);
		} catch (error) {
			problems.push(`${at}.file: ${error instanceof Error ? error.message : String(error)}`);
		}
		const names = new Set<string>();
		const patterns = variant.strings.flatMap((string, position) => {
			const where = `${at}.strings[${position}]`;
			if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(string.name)) problems.push(`${where}.name must be a word such as note`);
			if (names.has(string.name)) problems.push(`${where}.name is used twice`);
			names.add(string.name);
			if ((string.text === undefined) === (string.hex === undefined)) {
				problems.push(`${where} needs text or hex, and not both`);
				return [];
			}
			const pattern = patternOf(string);
			if (!pattern) {
				problems.push(`${where}.hex must be pairs such as 68 31 ?? 6F`);
				return [];
			}
			if (pattern.bytes.filter((byte) => byte !== -1).length < LEAST_BYTES) {
				problems.push(`${where} is shorter than ${LEAST_BYTES} bytes, and would match harmless files`);
				return [];
			}
			if (file && !isIn(pattern, file)) problems.push(`${where} is not in ${variant.file}`);
			return [pattern];
		});
		if (variant.need < 2 || variant.need > variant.strings.length) {
			problems.push(`${at}.need must be from 2 to the number of strings (${variant.strings.length})`);
		}
		return { ...variant, letter, patterns };
	});
	if (problems.length > 0) return { problems };

	const kind = KINDS.find(({ is }) => files.every(is));
	// Room for a changed copy, but not for a disk image that happens to hold one.
	const limit = Math.max(1, Math.ceil((2 * Math.max(...files.map((file) => file.length))) / MIB));
	const lines = [
		`rule ${draft.name}`,
		"{",
		"    meta:",
		`        description = ${quoted(ascii(draft.description))}`,
		`        author      = ${quoted(ascii(facts.author))}`,
		`        date        = ${quoted(facts.date)}`,
		`        sha256      = ${quoted(facts.sha256)}`,
		"",
		"    strings:",
		...variants.flatMap(({ label, letter, strings }, index) => [
			...(index > 0 ? [""] : []),
			...(variants.length > 1 ? [`        // ${ascii(label)}`] : []),
			...strings.flatMap((string) => [`        // ${ascii(string.why)}`, `        $${letter}_${string.name} = ${stringText(string)}`]),
		]),
		"",
		"    condition:",
		`        ${kind ? `${kind.condition} and ` : ""}filesize < ${limit}MB and`,
		"        (",
		...variants.map(({ letter, need, strings }, index) => {
			const count = need === strings.length ? "all" : String(need);
			return `            ${index > 0 ? "or " : ""}${count} of ($${letter}_*)`;
		}),
		"        )",
		"}",
		"",
	];
	const rule: CheckedRule = {
		text: lines.join("\n"),
		matches: (bytes) => {
			const file = bufferOf(bytes);
			if (file.length >= limit * MIB || (kind && !kind.is(file))) return false;
			return variants.some(({ need, patterns }) => patterns.filter((pattern) => isIn(pattern, file)).length >= need);
		},
	};
	variants.forEach(({ file }, index) => {
		if (!rule.matches(files[index]!)) problems.push(`the rule does not match ${file}`);
	});
	return problems.length > 0 ? { problems } : { rule, problems };
}
