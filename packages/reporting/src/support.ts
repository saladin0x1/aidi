/**
 * The check behind ADR 0018: a number or a piece of code in a sentence must be
 * in an output that the sentence cites. It compares text and nothing else, so
 * no wording can talk it into an answer.
 *
 * It proves that a value was in an output, not that the sentence is true.
 */
import type { InlineText } from "./inline.ts";

/** Names that happen to hold digits. They are vocabulary, not something found in a case. */
const VOCABULARY = new RegExp(
	`^(?:${[
		"sha-?(?:1|2|3|224|256|384|512)",
		"md5",
		"crc-?32",
		"base-?(?:16|32|58|64|85)",
		"utf-?(?:8|16|32)(?:le|be)?",
		"ipv[46]",
		"x86(?:[-_]64)?|x64|amd64|i[3-6]86|arm(?:64|v[78])|aarch64|mips(?:32|64)|win(?:16|32|64)",
		"(?:pe|elf)(?:32|64)\\+?",
		"aes(?:-?(?:128|192|256))?|rc[45]|chacha20|salsa20|ed25519|sm4",
		"(?:kernel|user|advapi|shell|gdi|ole|ws2_|msvcr|crypt|comctl)32(?:\\.dll)?",
		"(?:8|16|32|64|128|256|512|1024|2048|4096)-bit",
		"xgboost|ember2024",
		// MITRE ATT&CK identifiers are references to a catalogue.
		"(?:t[as]?|g|s)\\d{4}(?:\\.\\d{3})?",
	].join("|")})$`,
	"i",
);

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `evil[.]com` and `hxxp://` are how reports write what an output holds as `evil.com` and `http://`. */
const refang = (text: string) => text.replace(/\[\.\]|\(\.\)/g, ".").replace(/\[:\]/g, ":").replace(/\bhxxp/gi, "http");
const collapse = (text: string) => refang(text).toLowerCase().replace(/\s+/g, " ");
const withoutSeparators = (text: string) => text.replace(/(?<=\d)[,_](?=\d{3}(?!\d))/g, "");

/** What the cited outputs hold, prepared once for many lookups. */
export class Outputs {
	private readonly text: string;
	private readonly numbers: string;

	constructor(outputs: Iterable<string>) {
		this.text = collapse([...outputs].join("\n"));
		this.numbers = withoutSeparators(this.text);
	}

	/** Whether `code` appears as it is, apart from spacing, case, and `[.]`. */
	holds(code: string): boolean {
		const wanted = collapse(code).trim();
		return wanted.length > 0 && this.text.includes(wanted);
	}

	/** Whether the number stands on its own in an output: 19 is not in 190, and 3 is not in 3.14. */
	holdsNumber(word: string): boolean {
		const plain = withoutSeparators(word.toLowerCase());
		const hex = /^0x([0-9a-f]+)$|^([0-9][0-9a-f]*)h$/.exec(plain);
		const forms = hex
			? [`(?:0x)?0*${escaped((hex[1] ?? hex[2]!).replace(/^0+(?=.)/, ""))}h?`]
			: [
					// 0.932 is the value that an output prints as 0.9320.
					`${escaped(plain)}${/^\d+\.\d+$/.test(plain) ? "0*" : ""}`,
					...(/^\d+,\d+$/.test(plain) ? [escaped(plain.replace(",", "."))] : []),
				];
		return forms.some((form) => new RegExp(`(?<![\\w.])${form}(?![\\w]|[.,]\\d)`).test(this.numbers));
	}
}

/** The words of a sentence that hold a digit and are not vocabulary. */
export function numbersIn(prose: string): string[] {
	const found = new Set<string>();
	for (const [raw] of refang(prose).matchAll(/[\p{L}\p{N}_.,:+\-/\\]*\p{N}[\p{L}\p{N}_.,:+\-/\\]*/gu)) {
		const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+]+$/gu, "");
		if (word.length > 0 && !VOCABULARY.test(word)) found.add(word);
	}
	return [...found];
}

function supported(word: string, outputs: Outputs): boolean {
	if (outputs.holds(word) && /\p{L}/u.test(word) && !/^\d/.test(word)) return true;
	if (outputs.holdsNumber(word)) return true;
	// "674KB", "3rd", "190-byte", "34/68": the numbers inside must be there, each on its own.
	const parts = word.split(/[-/:+]/).filter((part) => /\d/.test(part));
	if (parts.length > 1 || (parts[0] !== undefined && parts[0] !== word)) {
		return parts.every((part) => VOCABULARY.test(part) || supported(part, outputs));
	}
	const unit = /^(\d[\d.,]*)(?:[a-z]{1,3})$/i.exec(word);
	return unit !== null && !/^\d+h$/i.test(word) && outputs.holdsNumber(unit[1]!);
}

/** What a sentence claims and the outputs do not hold. */
export function unsupported(text: InlineText, outputs: Outputs): string[] {
	const missing = new Set<string>();
	for (const run of text.runs) {
		if (run.code) {
			if (!outputs.holds(run.text)) missing.add(run.text);
			continue;
		}
		for (const word of numbersIn(run.text)) if (!supported(word, outputs)) missing.add(word);
	}
	return [...missing];
}
