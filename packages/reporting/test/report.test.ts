import { describe, expect, test } from "vitest";
import { buildReport, byteMap, checkDraft, COVER_ANSWER, COVER_LEDE, describeRun, DraftError, parseDraft } from "../src/index.ts";
import { fileOf, goodDraft, madeUpCase, SAMPLE } from "./fixture.ts";

const problems = (change: (draft: any) => void): readonly string[] => {
	const draft = goodDraft();
	change(draft);
	try {
		return checkDraft(parseDraft(draft), madeUpCase().sources()).problems;
	} catch (error) {
		if (error instanceof DraftError) return error.problems;
		throw error;
	}
};

const build = (overrides: object = {}) => {
	const { evidence, sources } = madeUpCase();
	return buildReport({
		draft: parseDraft(goodDraft()),
		sources: sources(),
		evidence,
		fileOf,
		aidiVersion: "0.1.0",
		writtenAt: Date.UTC(2026, 11, 30),
		...overrides,
	});
};

describe("the check", () => {
	test("accepts a draft whose sources hold it", () => {
		expect(problems(() => {})).toEqual([]);
	});

	test.each<[string, (draft: any) => void, RegExp]>([
		["a wrong number in the lede", (d) => (d.lede = "It has 191 parts. [R2]"), /^lede: "191" not found in R2$/],
		["a number without a source", (d) => (d.what = "It has 4096 bytes."), /^what: cite the saved answer that shows "4096"$/],
		["a true number from the wrong answer", (d) => (d.worry = "Score 0.9912. [R3]"), /^worry: "0.9912" not found in R3$/],
		["an answer that does not exist", (d) => (d.limits = "Untested. [R9]"), /no saved answer R9/],
		["a finding that does not exist", (d) => (d.limits = "Untested. [F7]"), /no finding F7/],
		["a number in the title", (d) => (d.title = "Dead in 99 Days"), /^title: "99" not found/],
		["a number in a heading", (d) => (d.sections[0].title = "The 12 calls"), /^sections\[0\].title: "12"/],
		["an invented line of code", (d) => (d.sections[0].blocks[2].parts[0].lines += "\n00401002 call system"), /"00401002 call system" not found in R2/],
		["an invented number in a note", (d) => (d.sections[0].blocks[2].parts[0].note = "Port 80."), /parts\[0\].note: "80"/],
		["an invented cell", (d) => (d.sections[0].blocks[3].rows[0][1] = "4445"), /rows\[0\]: "4445" not found in R2/],
		["an invented bar", (d) => (d.sections[0].blocks[4].bars[0].value = 0.5), /bars\[0\]: "0.5" not found in R1/],
		["an invented step", (d) => (d.sections[0].blocks[1].steps[1] = "Then 3 more. [R2]"), /steps\[1\]: "3" not found/],
		["an invented indicator", (d) => (d.indicators[0].value = "other.example.com"), /^indicators\[0\]: "other.example.com"/],
		["an invented place in the file", (d) => (d.marks[0].offset = 1), /^marks\[0\]: "1" not found/],
		["an invented action", (d) => (d.actions[0] = "Block port 80. [F1]"), /^actions\[0\]: "80" not found in F1/],
	])("refuses %s", (_name, change, message) => {
		const found = problems(change);
		expect(found.join("\n")).toMatch(new RegExp(message.source, "m"));
	});

	test("refuses a finding that a person has disproved", () => {
		const { store, finding, sources } = madeUpCase();
		store.setFindingState(finding.id, "disproved");
		expect(checkDraft(parseDraft(goodDraft()), sources()).problems.join()).toMatch(/a person has disproved F1/);
	});

	test("reports every problem at once", () => {
		const found = problems((d) => {
			d.what = "7";
			d.worry = "8";
			d.limits = "9";
		});
		expect(found.map((problem) => problem.split(":")[0])).toEqual(["what", "worry", "limits"]);
	});
});

describe("the shape", () => {
	test("needs a statement of what was not proved", () => {
		expect(problems((d) => delete d.limits)).toEqual(["limits must be a non-empty text"]);
	});

	test("refuses what is no draft", () => {
		for (const value of [null, "text", [], 7]) expect(() => parseDraft(value)).toThrow(DraftError);
		expect(problems((d) => (d.sections = []))).toEqual(["sections must be a non-empty list"]);
		expect(problems((d) => (d.sections[0].blocks[0].kind = "html")).join()).toMatch(/kind must be text, steps/);
		expect(problems((d) => (d.sections[0].blocks[3].rows[0] = ["one"])).join()).toMatch(/must have 2 cells/);
		expect(problems((d) => (d.lede = "x".repeat(COVER_LEDE + 1))).join()).toMatch(/longer than 240/);
		expect(problems((d) => (d.techniques[0].id = "powershell")).join()).toMatch(/must look like T1059/);
	});
});

describe("what a live model did wrong on 2026-12-30", () => {
	test("a list written into a text is refused, brackets in a sentence are not", () => {
		const found = problems((d) => (d.action = '["Cut the network.", "Call someone. [F1]"]'));
		expect(found).toEqual(["action is a list in brackets; write plain sentences"]);
		expect(problems((d) => (d.action = 'Look for "sample.elf" and cut the network. [F1]'))).toEqual([]);
	});

	test("the three answers have to fit on the cover", () => {
		for (const name of ["what", "worry", "action"]) {
			expect(problems((d) => (d[name] = "x".repeat(COVER_ANSWER + 1)))).toEqual([`${name} is longer than 260 characters`]);
		}
	});

	test("an answer that only a finding rests on is listed too, so its link leads somewhere", () => {
		const { store, sources, evidence } = madeUpCase();
		const runs = new Map(sources().runs);
		const { id } = store.recordToolRun({ tool: { name: "xonsh", version: "1" }, args: { command: "look again" } });
		store.attachOutput(id, { sha256: "c".repeat(64), bytes: 5 });
		runs.set("R3", { run: store.getToolRun(id)!, text: "quiet" });
		const event = store.addEvent({ evidenceId: evidence.id, dataType: "aidi:run:cited", sourceToolRun: id });
		store.addFinding({ claim: "It is quiet.", confidence: "low", supports: [event.id], toolRuns: [id] });
		const data = build({ draft: parseDraft(goodDraft()), sources: { runs, findings: store.listFindings() }, evidence });
		expect(data.findings[1]).toMatchObject({ label: "F2", runs: ["R3"] });
		expect(data.receipts.map(({ label }) => label)).toEqual(["R1", "R2", "R3"]);
	});
});

describe("the data for the page", () => {
	test("is the same for the same input", () => {
		expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
	});

	test("takes facts from the case, and lists what was cited", () => {
		const data = build({ analyst: "A. Person", model: "a-model" });
		expect(data.file).toEqual({ name: "sample.elf", size: "4,096", sha256: "a".repeat(64), md5: null });
		expect(data.receipts.map(({ label, what }) => [label, what])).toEqual([["R1", "sample.elf"], ["R2", "examine R2 ..."]]);
		expect(data.findings).toMatchObject([{ label: "F1", state: "recorded", confidence: "high", runs: ["R2"] }]);
		expect(data).toMatchObject({ analyst: "A. Person", model: "a-model", written: "2026-12-30", statements: 10, uncited: 5 });
	});

	test("groups the digits of whole numbers only", () => {
		const { sources, evidence } = madeUpCase();
		const draft = goodDraft() as any;
		draft.sections[0].blocks[4].bars.push({ label: "bytes", value: 4096 });
		const data = build({ draft: parseDraft(draft), sources: sources(), evidence });
		const bars = data.sections[0]!.blocks[4] as { bars: { shown: string }[] };
		expect(bars.bars.map(({ shown }) => shown)).toEqual(["0.9912", "0.932", "4,096"]);
	});

	test("defangs what could be clicked", () => {
		expect(build().indicators).toEqual([{ kind: "domain", value: "beacon[.]example[.]com" }]);
	});

	test("leaves no address that a PDF reader could open, wherever it stands", () => {
		const { store, sources, evidence } = madeUpCase();
		const runs = new Map(sources().runs);
		runs.set("R3", { ...runs.get("R3")!, text: "GET http://evil.example.com/a HTTPS://evil.example.com/b" });
		const draft = goodDraft() as any;
		draft.lede = "It asks `http://evil.example.com/a` for orders. [R3]";
		draft.sections[0].blocks[2] = { kind: "code", source: "R3", parts: [{ lines: "HTTPS://evil.example.com/b" }] };
		draft.indicators = [{ kind: "url", value: "http://evil.example.com/a", source: "R3" }];
		const data = build({ draft: parseDraft(draft), sources: { runs, findings: store.listFindings() }, evidence });
		expect(JSON.stringify(data)).not.toMatch(/https?:\/\//i);
		expect(data.indicators[0]!.value).toBe("hxxp://evil[.]example[.]com/a");
	});

	test("says what a command did, not what it imported", () => {
		const { sources } = madeUpCase();
		const run = { ...sources().runs.get("R2")!.run, args: { command: "import struct\n# look\nd = open('x')\nprint(d)" } };
		expect(describeRun(run)).toBe("d = open('x') ...");
	});

	test("a mark must lie inside the file", () => {
		const { evidence, sources } = madeUpCase();
		const draft = parseDraft(goodDraft());
		const small = { ...evidence, sizeBytes: 600 };
		expect(() => buildReport({ draft, sources: sources(), evidence: small, fileOf, aidiVersion: "1", writtenAt: 0 })).toThrow(/ends after the last byte/);
	});
});

describe("the picture of the file", () => {
	test("has one square per piece, and marks the ones a mark touches", () => {
		const bytes = new Uint8Array(1536 * 4);
		bytes.set([1, 2, 3, 4], 8);
		const map = byteMap(bytes, [{ offset: 7, length: 2, label: "x" }])!;
		expect(map).toMatchObject({ columns: 64, bytesPerSquare: 4, marked: [1, 2] });
		expect(map.squares).toHaveLength(1536);
		expect(map.squares.slice(0, 4)).toEqual([0, 0, 1, 0]);
	});

	test("works for files of any size, and is absent for an empty one", () => {
		expect(byteMap(new Uint8Array(0))).toBeUndefined();
		expect(byteMap(new Uint8Array([7]))!.squares).toEqual([0]);
		expect(byteMap(new Uint8Array(1537))!.squares).toHaveLength(769);
	});
});

describe("the rule in a report", () => {
	test("says how it did on the other files of the case", () => {
		const others = [
			{ name: "copy.elf", bytes: SAMPLE },
			{ name: "clean.elf", bytes: new Uint8Array(500) },
		];
		expect(build({ others }).yara).toMatchObject({ files: ["sample.elf"], others: 2, hits: ["copy.elf"] });
		expect(build().yara).toMatchObject({ others: 0, hits: [] });
	});

	test("is refused when a string is not in the file, or a reason claims a number nobody saw", () => {
		const draft = goodDraft() as any;
		draft.yara.variants[0].strings[0].text = "beacon.example.org";
		expect(() => build({ draft: parseDraft(draft) })).toThrow(/yara.variants\[0\].strings\[0\] is not in sample.elf/);
		expect(problems((d) => (d.yara.variants[0].strings[0].why = "Used by 77 gangs")).join()).toMatch(/strings\[0\].why: "77"/);
	});

	test("may be missing only with a reason", () => {
		const without = (more: object) => problems((d) => Object.assign(d, { yara: undefined }, more));
		expect(without({})).toEqual(["yara: suggest a rule that finds this file elsewhere, or say in noRule why there is none"]);
		expect(without({ noRule: "It is a harmless text file." })).toEqual([]);
		const data = build({ draft: parseDraft({ ...goodDraft(), yara: undefined, noRule: "It is harmless." }) });
		expect(data).toMatchObject({ yara: null, noRule: { runs: [{ text: "It is harmless." }] } });
	});
});
