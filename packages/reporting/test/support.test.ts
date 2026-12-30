import { describe, expect, test } from "vitest";
import { Outputs, parseInline, unsupported, visible } from "../src/index.ts";

const missing = (sentence: string, ...outputs: string[]) => unsupported(parseInline(sentence), new Outputs(outputs));

describe("a number in a sentence", () => {
	const output = "entry 0x00522000, 1512960 bytes, score 0.3548, 190 items, at 11:40:25.231, UPX 5.02, 34/68, -0.98";

	test.each([
		"It starts at 0x522000.",
		"It starts at 522000h.",
		"The file has 1,512,960 bytes.",
		"The score is 0.3548, so not flagged.",
		"(190)",
		"A 190-byte block.",
		"At 11:40:25.231 it called.",
		"Packed with UPX 5.02.",
		"34 of 68 engines, or 34/68.",
		"Pushed down by 0.98.",
	])("holds: %s", (sentence) => {
		expect(missing(sentence, output)).toEqual([]);
	});

	test.each([
		["It has 1,512,961 bytes.", "1,512,961"],
		["It has 19 items.", "19"],
		["It has 90 items.", "90"],
		["The score is 0.354.", "0.354"],
		["The score is 0.35.", "0.35"],
		["The score is 0.35480.", "0.35480"],
		["Version 5.0.", "5.0"],
		["It starts at 0x52200.", "0x52200"],
		["It starts at 0x22000.", "0x22000"],
		["A 191-byte block.", "191-byte"],
		["About 1.5MB.", "1.5MB"],
	])("does not hold: %s", (sentence, word) => {
		expect(missing(sentence, output)).toEqual([word]);
	});

	test("may leave out zeros at the end, but not other digits", () => {
		expect(missing("Level 0.932.", "level 0.9320")).toEqual([]);
		expect(missing("Level 0.932.", "level 0.9321")).toEqual(["0.932"]);
	});

	test("that is only a name needs no source", () => {
		expect(missing("Its SHA-256 and MD5, a PE32 file for x86-64, Base64, T1059.001, kernel32.dll, a 16-bit value.")).toEqual([]);
		expect(missing("SHA-255 and T105 are not names.")).toEqual(["SHA-255", "T105"]);
	});

	test("in another script or with a unit is still a number", () => {
		expect(missing("It has ١٩ items.", output)).toEqual(["١٩"]);
		expect(missing("It waited 190ms.", output)).toEqual([]);
		expect(missing("It waited 191ms.", output)).toEqual(["191ms"]);
	});
});

describe("code in a sentence", () => {
	const output = "push  offset aKernel32\n\tcall ds:LoadLibraryA\nhttp://evil.example.com/a.bin";

	test("must be in the output, whatever its spacing, case, or defanging", () => {
		expect(missing("`push offset aKernel32` then `LoadLibraryA`", output)).toEqual([]);
		expect(missing("It calls `hxxp://evil[.]example[.]com/a.bin`.", output)).toEqual([]);
		expect(missing("It calls `WinExec`.", output)).toEqual(["WinExec"]);
	});

	test("cannot hide a number or a citation", () => {
		expect(missing("`4444`", output)).toEqual(["4444"]);
		expect(parseInline("`[R9]` and [R1, F2] [R1]").cites).toEqual(["R1", "F2"]);
	});
});

test("characters that hide or reverse text become visible", () => {
	expect(visible("gnp.exe\u202egpj.\u0007\u200b")).toBe("gnp.exe\ufffdgpj.\ufffd\ufffd");
	expect(parseInline("a**b `c` d**e").runs).toEqual([
		{ text: "a" },
		{ text: "b ", bold: true },
		{ text: "c", code: true, bold: true },
		{ text: " d", bold: true },
		{ text: "e" },
	]);
});
