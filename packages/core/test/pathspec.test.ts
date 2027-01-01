import { describe, expect, it } from "vitest";
import type { EvidenceId } from "../src/ids.ts";
import { formatPathSpec, pathSpec } from "../src/pathspec.ts";

const id = "evidence_0123456789abcdef01234567" as EvidenceId;

describe("pathSpec", () => {
	it("needs at least one segment, so a pathspec always names something inside the evidence", () => {
		expect(() => pathSpec(id, [])).toThrow(/at least one segment/);
	});

	it("rejects an empty segment, so a blank cannot silently stand in for a real name", () => {
		expect(() => pathSpec(id, ["volume", "", "file"])).toThrow(/must not be empty/);
	});

	it("copies the segments, so mutating the caller's array afterwards cannot change the spec", () => {
		const segments = ["volume", "dir", "file"];
		const spec = pathSpec(id, segments);
		segments.push("injected");
		segments[0] = "tampered";
		expect(spec.segments).toEqual(["volume", "dir", "file"]);
	});

	it("formats as e:<id>:<segments joined by /> for logs and reports", () => {
		expect(formatPathSpec(pathSpec(id, ["p1", "p2", "f"]))).toBe(`e:${id}:p1/p2/f`);
	});
});
