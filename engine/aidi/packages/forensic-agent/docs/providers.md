# Providers

| Provider | ID | API key variable |
|---|---|---|
| Anthropic | `anthropic` | `ANTHROPIC_API_KEY` |
| DeepSeek | `deepseek` | `DEEPSEEK_API_KEY` |
| Mistral | `mistral` | `MISTRAL_API_KEY` |
| OpenAI | `openai` | `OPENAI_API_KEY` |
| OpenRouter | `openrouter` | `OPENROUTER_API_KEY` |
| Z.AI | `zai` | `ZAI_API_KEY` |

Z.AI uses the GLM Coding Plan endpoint, `https://api.z.ai/api/coding/paas/v4`.

## Sign in

Use `/login` in a session or `aidi auth login <provider>`, or set the variable. Saved credentials go in `auth.json` in the [agent directory](configuration.md#agent-directory).

OpenAI and OpenRouter also offer a browser sign-in. OpenAI's uses your ChatGPT plan, and OpenAI decides which plans may be used in other apps: expect it to need Plus or Pro on a personal account. When it refuses the first sign-in, Aïdi opens one more, then explains what to do. An OpenAI API key does not depend on the plan.

Logins that would need an app registered for Aïdi, or would present Aïdi as another product, are off. Claude subscription tokens are refused for that reason; use an API key.

## Deferred providers

The engine still contains the other providers Pi supports. They are not enabled until reviewed, and naming one prints a message that says so. A service with a compatible API can be added in [`models.json`](models.md#configure-a-compatible-endpoint).

## What leaves the Mac

Everything the agent reads can be sent to the provider you choose. For confidential evidence, choose deliberately, or use a local model.
