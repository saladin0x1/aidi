import { describe, expect, it } from "vitest";
import { getAidiUserAgent } from "../src/utils/aidi-user-agent.ts";

describe("getAidiUserAgent", () => {
	it("formats Aïdi's detailed user agent", () => {
		const runtime = process.versions.bun ? `bun/${process.versions.bun}` : `node/${process.version}`;
		const userAgent = getAidiUserAgent("1.2.3");

		expect(userAgent).toBe(`aidi/1.2.3 (${process.platform}; ${runtime}; ${process.arch})`);
		expect(userAgent).toMatch(/^aidi\/[^\s()]+ \([^;()]+;\s*[^;()]+;\s*[^()]+\)$/);
	});
});
