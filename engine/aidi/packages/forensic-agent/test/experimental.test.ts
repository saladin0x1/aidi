import { afterEach, describe, expect, it } from "vitest";
import { areExperimentalFeaturesEnabled } from "../src/core/experimental.ts";

describe("areExperimentalFeaturesEnabled", () => {
	const originalPiExperimental = process.env.AIDI_EXPERIMENTAL;

	afterEach(() => {
		if (originalPiExperimental === undefined) {
			delete process.env.AIDI_EXPERIMENTAL;
		} else {
			process.env.AIDI_EXPERIMENTAL = originalPiExperimental;
		}
	});

	it("returns false when AIDI_EXPERIMENTAL is unset", () => {
		delete process.env.AIDI_EXPERIMENTAL;

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns false when AIDI_EXPERIMENTAL is empty", () => {
		process.env.AIDI_EXPERIMENTAL = "";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns true when AIDI_EXPERIMENTAL is set to 1", () => {
		process.env.AIDI_EXPERIMENTAL = "1";

		expect(areExperimentalFeaturesEnabled()).toBe(true);
	});

	it("returns false when AIDI_EXPERIMENTAL is set to 0", () => {
		process.env.AIDI_EXPERIMENTAL = "0";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns false when AIDI_EXPERIMENTAL is set to a non-1 value", () => {
		process.env.AIDI_EXPERIMENTAL = "true";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});
});
