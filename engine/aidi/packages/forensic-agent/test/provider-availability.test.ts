import { builtinProviders } from "@aidi/ai/providers/all";
import { describe, expect, it } from "vitest";
import {
	deferredProviderNote,
	ENABLED_BUILTIN_PROVIDERS,
	enabledBuiltinProviders,
} from "../src/core/provider-availability.ts";

describe("provider availability", () => {
	const enabled = enabledBuiltinProviders(builtinProviders());

	it("registers only the enabled built-in providers", () => {
		expect(enabled.map((provider) => provider.id).sort()).toEqual(["anthropic", "mistral", "openai", "openrouter"]);
	});

	it("keeps only OAuth logins that identify as Aïdi", () => {
		const oauth = enabled.filter((provider) => provider.auth.oauth).map((provider) => provider.id);
		expect(oauth.sort()).toEqual(["openai", "openrouter"]);
		const anthropic = enabled.find((provider) => provider.id === "anthropic");
		expect(anthropic?.auth.oauth).toBeUndefined();
		expect(anthropic?.auth.apiKey).toBeDefined();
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
