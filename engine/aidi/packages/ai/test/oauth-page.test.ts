import { describe, expect, it } from "vitest";
import { oauthErrorHtml, oauthSuccessHtml } from "../src/utils/oauth-page.ts";

describe("sign-in result page", () => {
	it("shows a happy dog on success and a sad dog on failure", () => {
		const success = oauthSuccessHtml("Done");
		const failure = oauthErrorHtml("Failed");
		expect(success).toContain('aria-label="happy dog"');
		expect(success).not.toContain("sad dog");
		expect(failure).toContain('aria-label="sad dog"');
		expect(failure).not.toContain("happy dog");
	});
});
