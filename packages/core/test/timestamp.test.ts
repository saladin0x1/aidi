import { describe, expect, it } from "vitest";
import { compareTimestamps, forensicTimestamp, formatTimestamp, systemTimestamp } from "../src/timestamp.ts";

describe("forensicTimestamp", () => {
	it("keeps raw value, precision, and timezone source", () => {
		const ts = forensicTimestamp({
			epochMs: 1733_000_000_000,
			precision: "second",
			timezoneSource: "artifact:embedded",
			raw: "2024-12-01 00:26:40",
		});
		expect(ts.epochMs).toBe(1733_000_000_000);
		expect(ts.raw).toBe("2024-12-01 00:26:40");
		expect(ts.precision).toBe("second");
	});

	it("rejects non-finite epochs", () => {
		expect(() =>
			forensicTimestamp({
				epochMs: Number.NaN,
				precision: "second",
				timezoneSource: "assumed:UTC",
				raw: "x",
			}),
		).toThrow(RangeError);
	});

	it("rejects unknown precision", () => {
		expect(() =>
			forensicTimestamp({
				epochMs: 0,
				// biome-ignore lint/suspicious/noExplicitAny: testing invalid input
				precision: "fortnight" as never,
				timezoneSource: "assumed:UTC",
				raw: "x",
			}),
		).toThrow(TypeError);
	});

	it("rejects empty timezone source and raw value", () => {
		expect(() =>
			forensicTimestamp({ epochMs: 0, precision: "date", timezoneSource: "", raw: "x" }),
		).toThrow(TypeError);
		expect(() =>
			forensicTimestamp({ epochMs: 0, precision: "date", timezoneSource: "assumed:UTC", raw: "" }),
		).toThrow(TypeError);
	});
});

describe("formatTimestamp", () => {
	it("renders ISO UTC plus precision, timezone source, and raw", () => {
		const text = formatTimestamp(
			forensicTimestamp({
				epochMs: 0,
				precision: "date",
				timezoneSource: "system:Europe/Paris",
				raw: "1970-01-01",
			}),
		);
		expect(text).toContain("1970-01-01T00:00:00.000Z");
		expect(text).toContain("precision=date");
		expect(text).toContain("tz=system:Europe/Paris");
		expect(text).toContain("raw=1970-01-01");
	});
});

describe("systemTimestamp", () => {
	it("records system origin and millisecond precision", () => {
		const ts = systemTimestamp(1234);
		expect(ts.precision).toBe("millisecond");
		expect(ts.timezoneSource).toBe("system:UTC");
		expect(ts.raw).toBe("1970-01-01T00:00:01.234Z");
	});
});

describe("compareTimestamps", () => {
	it("orders by epoch", () => {
		const a = systemTimestamp(100);
		const b = systemTimestamp(200);
		expect(compareTimestamps(a, b)).toBeLessThan(0);
		expect(compareTimestamps(b, a)).toBeGreaterThan(0);
		expect(compareTimestamps(a, a)).toBe(0);
	});
});
