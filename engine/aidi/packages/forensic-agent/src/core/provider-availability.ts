import type { Provider } from "@aidi/ai";
import * as builtinProviderCatalog from "@aidi/ai/providers/all";

/**
 * Which built-in providers Aïdi enables, and which logins they keep.
 *
 * The engine still contains every provider inherited from Pi. Aïdi enables only the ones it has
 * reviewed; the rest are deferred: their code stays, but they are not registered, so they are absent
 * from /login, --provider, and the model list, and naming one explains that it is deferred
 * (docs/planning/backlog.md B15). Enabling one later is a change to `ENABLED_BUILTIN_PROVIDERS`.
 */
export const ENABLED_BUILTIN_PROVIDERS: ReadonlySet<string> = new Set([
	"anthropic",
	"deepseek",
	"mistral",
	"openai",
	"openrouter",
	"zai",
]);

/**
 * Enabled providers whose browser (OAuth) login identifies as Aïdi itself: OpenAI's agent login
 * registers a client under Aïdi's name, and OpenRouter's login names the calling app. Other OAuth
 * logins need a client registered for Aïdi or present Aïdi as another product (for example
 * Anthropic's subscription login presents as Claude Code), so they are switched off and those
 * providers take API keys only (docs/planning/backlog.md B14).
 */
const OAUTH_LOGIN_PROVIDERS: ReadonlySet<string> = new Set(["openai", "openrouter"]);

/** The built-in providers Aïdi registers, with logins it does not support removed. */
export function enabledBuiltinProviders(providers: readonly Provider[]): Provider[] {
	return providers
		.filter((provider) => ENABLED_BUILTIN_PROVIDERS.has(provider.id))
		.map((provider) =>
			provider.auth.oauth && !OAUTH_LOGIN_PROVIDERS.has(provider.id)
				? { ...provider, auth: { ...provider.auth, oauth: undefined } }
				: provider,
		);
}

/**
 * A sentence to append when a user names a provider that exists in the engine but is deferred,
 * or undefined for any other name.
 */
export function deferredProviderNote(providerRef: string): string | undefined {
	const ref = providerRef.toLowerCase();
	for (const { id } of builtinProviderCatalog.builtinProviders()) {
		if (id.toLowerCase() === ref && !ENABLED_BUILTIN_PROVIDERS.has(id)) {
			return `"${id}" is not enabled in Aïdi yet: it is deferred until reviewed. Enabled providers: ${[...ENABLED_BUILTIN_PROVIDERS].join(", ")}.`;
		}
	}
	return undefined;
}
