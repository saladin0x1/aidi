import { createModels } from "@aidi/ai";
import { builtinProviders } from "@aidi/ai/providers/all";
import { describe, expect, it, vi } from "vitest";
import {
	deferredProviderNote,
	ENABLED_BUILTIN_PROVIDERS,
	enabledBuiltinProviders,
} from "../src/core/provider-availability.ts";

describe("provider availability", () => {
	const enabled = enabledBuiltinProviders(builtinProviders());

	it("registers only the enabled built-in providers", () => {
		expect(enabled.map((provider) => provider.id).sort()).toEqual([
			"anthropic",
			"deepseek",
			"mistral",
			"openai",
			"openrouter",
			"zai",
		]);
	});

	it("keeps only OAuth logins that identify as Aïdi", () => {
		const oauth = enabled.filter((provider) => provider.auth.oauth).map((provider) => provider.id);
		expect(oauth.sort()).toEqual(["openai", "openrouter"]);
		const anthropic = enabled.find((provider) => provider.id === "anthropic");
		expect(anthropic?.auth.oauth).toBeUndefined();
		expect(anthropic?.auth.apiKey).toBeDefined();
	});

	it.each([
		["zai", "ZAI_API_KEY", "https://api.z.ai/api/coding/paas/v4/chat/completions"],
		["deepseek", "DEEPSEEK_API_KEY", "https://api.deepseek.com/chat/completions"],
	])("%s reads %s, has bundled models, and contacts only its own API", async (id, envVar, url) => {
		vi.stubEnv(envVar, "test-key");
		const requests: { url: string; authorization: string | null }[] = [];
		vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			requests.push({ url: request.url, authorization: request.headers.get("authorization") });
			return new Response("{}", { status: 401 });
		});
		try {
			const models = createModels();
			models.setProvider(enabled.find((provider) => provider.id === id)!);
			const model = models.getModels(id)[0]!;
			const result = await models.completeSimple(
				model,
				{ messages: [{ role: "user", content: "hi", timestamp: 0 }] },
				{ maxRetries: 0 },
			);
			expect(result.stopReason).toBe("error");
			expect(requests).toEqual([{ url, authorization: "Bearer test-key" }]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("explains that an inherited provider is deferred", () => {
		expect(deferredProviderNote("xai")).toContain('"xai" is not enabled in Aïdi yet');
		expect(deferredProviderNote("GitHub-Copilot")).toContain("deferred");
	});

	it("adds no note for enabled or unknown providers", () => {
		for (const id of ENABLED_BUILTIN_PROVIDERS) expect(deferredProviderNote(id)).toBeUndefined();
		expect(deferredProviderNote("no-such-provider")).toBeUndefined();
	});
});
