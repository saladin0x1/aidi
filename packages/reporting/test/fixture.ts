/** A made-up case: one harmless file, two saved answers, one finding. */
import { createCase, InMemoryCaseStore } from "@aidi/core";
import type { Sources } from "../src/index.ts";

export const OUTPUTS = {
	R1: "SUSPICIOUS: score 0.9912, alarm level 0.9320\nFile: sample.elf, 4096 bytes",
	R2: "00401000  push  rbp\n00401001  call  connect\nbeacon.example.com port 4444\nkey at 0x200, 512 bytes",
	R3: "nothing here",
};

/** The bytes of `sample.elf`: what the rule of the draft below looks for, and zeros. */
export const SAMPLE = new Uint8Array(4096);
SAMPLE.set(Buffer.from("\x7fELF"), 0);
SAMPLE.set(Buffer.from("beacon.example.com"), 100);
SAMPLE.set([0x55, 0x48, 0x89, 0xe5, 0x90, 0x0f, 0x05], 200);

export function fileOf(name: string): Uint8Array {
	if (name === "sample.elf") return SAMPLE;
	throw new Error(`${name} is not evidence of this case`);
}

export function madeUpCase() {
	let id = 0;
	const store = new InMemoryCaseStore(createCase({ name: "made up" }), {
		idFactory: (prefix) => `${prefix}_${++id}`,
		now: () => Date.UTC(2026, 0, 2, 3, 4, 5),
	});
	const evidence = store.registerEvidence({
		displayName: "sample.elf",
		hashes: { sha256: "a".repeat(64) },
		sizeBytes: 4096,
		source: { kind: "file", path: "/intake/sample.elf" },
	});
	const runs = new Map<string, { run: ReturnType<typeof store.recordToolRun>; text: string }>();
	for (const [label, text] of Object.entries(OUTPUTS)) {
		const { id: runId } = store.recordToolRun({
			tool: { name: label === "R1" ? "score_file" : "xonsh", version: "1" },
			args: label === "R1" ? { file: "sample.elf" } : { command: `examine ${label}\nsecond line` },
		});
		store.attachOutput(runId, { sha256: "b".repeat(64), bytes: text.length });
		runs.set(label, { run: store.getToolRun(runId)!, text });
	}
	const cited = runs.get("R2")!.run.id;
	const event = store.addEvent({ evidenceId: evidence.id, dataType: "aidi:run:cited", sourceToolRun: cited });
	const finding = store.addFinding({
		claim: "It connects to `beacon.example.com` on port 4444.",
		confidence: "high",
		supports: [event.id],
		toolRuns: [cited],
		limitations: ["Read from the code, not seen on a network."],
	});
	const sources = (): Sources => ({ runs, findings: store.listFindings() });
	return { store, evidence, finding, sources };
}

export const goodDraft = () => ({
	title: "Phones Home",
	lede: "A small program that calls a stranger. [F1]",
	file: "sample.elf",
	marks: [{ offset: "0x200", length: 512, label: "the key", source: "R2" }],
	what: "A program that opens a connection.",
	worry: "Yes. The score is 0.9912. [R1]",
	action: "Cut the network.",
	sections: [
		{
			title: "The call",
			blocks: [
				{ kind: "text", text: "It calls `connect`. [R2]" },
				{ kind: "steps", steps: ["It starts at `00401000`. [R2]", "It connects. See section 1."] },
				{ kind: "code", source: "R2", parts: [{ lines: "00401000 push rbp\n00401001 call connect", note: "**Opens** the connection.", alarm: true }] },
				{ kind: "table", source: "R2", columns: ["name", "port"], rows: [["`beacon.example.com`", "4444"]] },
				{ kind: "bars", source: "R1", unit: "score", bars: [{ label: "this file", value: 0.9912, alarm: true }, { label: "alarm level", value: 0.932 }] },
			],
		},
	],
	actions: ["Block port 4444. [F1]"],
	indicators: [{ kind: "domain", value: "beacon.example.com", source: "R2" }],
	techniques: [{ id: "T1071.001", name: "web protocols" }],
	yara: {
		name: "Made_Up_Beacon",
		description: "A made-up program that calls port 4444",
		variants: [
			{
				label: "as it arrives",
				file: "sample.elf",
				strings: [
					{ name: "host", text: "beacon.example.com", why: "The name it calls" },
					{ name: "code", hex: "55 48 89 e5 ?? 0f 05", why: "How it starts" },
				],
			},
		],
	} as object | undefined,
	limits: "It was never run.",
	closing: "It only wanted to talk.",
});
