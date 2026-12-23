# Models

Choose a model with `/model`, or at startup:

```text
aidi --provider openrouter --model <pattern>
aidi --list-models [search]
```

`/thinking` sets how much the model reasons, from `off` to `max`; a model offers only the levels it supports.

Aïdi ships with a list of models for each [provider](providers.md) and does not refresh it from Pi's catalog, so a very new model can be missing. Add it as shown below.

## Configure a compatible endpoint

Add a provider to `~/.aidi/agent/models.json`. This example is a model server on this Mac:

```json
{
	"providers": {
		"local": {
			"baseUrl": "http://127.0.0.1:8080/v1",
			"api": "openai-completions",
			"apiKey": "unused",
			"models": [{ "id": "my-model", "contextWindow": 32768, "maxTokens": 4096 }]
		}
	}
}
```

To add a missing model to an enabled provider, use that provider's ID and list only the model.

`apiKey` and header values can be literal, `$NAME` for an environment variable, or `!command` for a command's output. The command runs on the host.

An invalid file is reported and ignored as a whole. [Models configuration](models-configuration.md) lists every field.

## Describe model input and caching

- `input` lists what the model accepts: `text`, or `text` and `image`.
- `inputLimits` sets the largest request and image sizes and counts. Images are resized to fit before they enter the conversation.
- `promptCache` gives how long, in seconds, the provider keeps a cached prompt.

Set these only from the provider's documentation. A wrong limit causes rejected requests or needlessly shrunken images.
