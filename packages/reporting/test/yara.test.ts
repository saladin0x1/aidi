import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { checkRule, type YaraDraft, type YaraString } from "../src/index.ts";
import { fileOf, goodDraft, SAMPLE } from "./fixture.ts";

const FACTS = { sha256: "a".repeat(64), author: "Ada Exämple, with Aïdi", date: "2026-12-30" };
const string = (more: Partial<YaraString>): YaraString => ({ name: "one", why: "Because", ...more });
const draft = (strings: YaraString[], more: object = {}): YaraDraft => ({
	name: "Some_Rule",
	description: "x",
	variants: [{ label: "as it arrives", file: "f", need: strings.length, strings, ...more }],
});
const good = goodDraft().yara as YaraDraft;
const complete: YaraDraft = { ...good, variants: good.variants.map((variant) => ({ ...variant, need: 2 })) };

test("the text of a rule", () => {
	expect(checkRule(complete, FACTS, fileOf).rule?.text).toBe(`rule Made_Up_Beacon
{
    meta:
        description = "A made-up program that calls port 4444"
        author      = "Ada Example, with Aidi"
        date        = "2026-12-30"
        sha256      = "${"a".repeat(64)}"

    strings:
        // The name it calls
        $a_host = "beacon.example.com" ascii
        // How it starts
        $a_code = { 55 48 89 E5 ?? 0F 05 }

    condition:
        uint32(0) == 0x464C457F and filesize < 1MB and
        (
            all of ($a_*)
        )
}
`);
});

describe("a rule is refused", () => {
	const file = Buffer.from("the quick brown fox jumps over the lazy dog");
	const fox = string({ name: "fox", text: "quick brown" });
	const problems = (rule: YaraDraft) => checkRule(rule, FACTS, () => file).problems.join("\n");

	test.each<[string, YaraDraft, RegExp]>([
		["when a string is not in the file", draft([fox, string({ text: "lazy cat" })]), /strings\[1\] is not in f/],
		["when a text is only there as another width", draft([fox, string({ text: "lazy dog", wide: true })]), /strings\[1\] is not in f/],
		["when a string is too short to mean anything", draft([fox, string({ text: "the" })]), /shorter than 6 bytes/],
		["when it is mostly wildcards", draft([fox, string({ hex: "74 ?? ?? ?? ?? ?? ?? 63" })]), /shorter than 6 bytes/],
		["for a single string", draft([fox]), /need must be from 2/],
		["when it needs more strings than it has", draft([fox, string({ text: "lazy dog" })], { need: 3 }), /need must be from 2/],
		["for text and hex at once", draft([fox, string({ text: "lazy dog", hex: "6c" })]), /text or hex, and not both/],
		["for hex that is none", draft([fox, string({ hex: "6c 6" })]), /must be pairs/],
		["for a name that YARA reserves", { ...draft([fox, string({ text: "lazy dog" })]), name: "condition" }, /yara.name/],
		["for a name that would end the rule", { ...draft([fox, string({ text: "lazy dog" })]), name: "x { condition: true }" }, /yara.name/],
		["for the same name twice", draft([fox, { ...fox, text: "lazy dog" }]), /used twice/],
	])("%s", (_name, rule, message) => {
		expect(problems(rule)).toMatch(message);
	});

	test("when it names a file that the case does not have", () => {
		const unknown = () => {
			throw new Error("other is not evidence of this case");
		};
		expect(checkRule(complete, FACTS, unknown).problems.join()).toMatch(/variants\[0\].file: other is not evidence/);
	});
});

test("an address in a rule is no link, and is still the same string", () => {
	const file = Buffer.from("GET http://evil.example.com/a and beacon-id");
	const rule = checkRule(draft([string({ text: "http://evil.example.com" }), string({ name: "id", text: "beacon-id" })]), FACTS, () => file).rule!;
	expect(rule.text).toContain('"http\\x3a//evil.example.com" ascii');
	expect(rule.matches(file)).toBe(true);
});

// The rule is written and matched without YARA. Here the real one says whether both are right.
const python = ["python3", "/usr/local/bin/python3"].find((each) => spawnSync(each, ["-c", "import yara"]).status === 0);
describe.skipIf(!python)("the real YARA agrees", () => {
	const nasty = Buffer.concat([
		Buffer.from('\x7fELF quote " slash \\ tab \t line \n é http://evil.example.com/ // */ } '),
		Buffer.from("wide text", "utf16le"),
		Buffer.from([0x68, 0x31, 0x8b, 0x6f, 0x87, 0xff, 0xd5]),
		Buffer.alloc(100),
	]);
	const strings = [
		string({ name: "quote", text: 'quote " slash \\ tab \t line \n é', why: 'Ends */ a comment "\n and starts // one' }),
		string({ name: "address", text: "http://evil.example.com/ // */ }" }),
		string({ name: "wide", text: "wide text", wide: true }),
		string({ name: "winexec", hex: "{ 68 31 8b ?? 87 FF d5 }" }),
	];
	const changed = (at: number, byte: number) => {
		const copy = Buffer.from(nasty);
		copy[at] = byte;
		return copy;
	};
	const files = {
		itself: nasty,
		"another ninth byte before the end of the code": changed(nasty.length - 104, 0x11),
		"another kind of file": changed(0, 0x20),
		"one string gone": changed(8, 0x20),
		"three strings gone": Buffer.from(nasty).fill(0, 5, 70),
		empty: Buffer.alloc(0),
		"the made-up sample": Buffer.from(SAMPLE),
	};
	const two = { ...draft(strings, { need: 3 }) };
	const both: YaraDraft = {
		...two,
		variants: [...two.variants, { label: "unpacked", file: "sample", need: 2, strings: complete.variants[0]!.strings }],
	};

	test.each([["one form", two], ["two forms", both]])("on a rule with %s", (_name, rule) => {
		const { rule: made, problems } = checkRule(rule, FACTS, (name) => (name === "sample" ? SAMPLE : nasty));
		expect(problems).toEqual([]);
		const folder = mkdtempSync(join(tmpdir(), "aidi-yara-"));
		try {
			writeFileSync(join(folder, "rule.yar"), made!.text);
			Object.values(files).forEach((bytes, index) => writeFileSync(join(folder, String(index)), bytes));
			const script = `import sys, yara
rule = yara.compile(sys.argv[1] + "/rule.yar", error_on_warning=True)
print(",".join(str(bool(rule.match(sys.argv[1] + "/" + str(i)))) for i in range(int(sys.argv[2]))))`;
			const answer = execFileSync(python!, ["-I", "-c", script, folder, String(Object.keys(files).length)], { encoding: "utf8" });
			const ours = Object.entries(files).map(([name, bytes]) => [name, made!.matches(bytes)]);
			const theirs = answer.trim().split(",").map((word, index) => [Object.keys(files)[index], word === "True"]);
			expect(ours).toEqual(theirs);
			expect(ours.filter(([, hit]) => hit).length).toBeGreaterThan(1);
			expect(ours.some(([, hit]) => !hit)).toBe(true);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});
});
