# Code Mode

The `codemode` tool runs JavaScript that calls other tools, for batching calls or filtering large output. It is off by default; `aidi --tools +codemode` turns it on. Each tool call in a script passes the [permission gate](forensic-policy.md) separately.

## Scripts

The input is the body of an async function:

```js
const [files, log] = await Promise.all([
	tools.ls({ path: "." }),
	tools.vm_log({ vm: "example" }),
]);
return { files, lastLines: log.split("\n").slice(-20) };
```

| Global | Does |
|---|---|
| `tools.<name>(args)` | Calls a tool. Resolves to its text, or to JSON if it declares an output type; rejects on failure |
| `api(...)` | Shows declarations of tools or namespaces, or searches with `{ query }` |
| `text(value)`, `return` | Send output to the model |
| `image(block)` | Sends an image |
| `console.log()` | Adds a line after the other output |
| `store(key, value)`, `load(key)` | Keep JSON values between scripts in a session; storing `undefined` deletes |
| `exit()` | Ends the script |

Only what the script returns or sends comes back. Tool calls made before a failure are not undone.

## Limits

An optional first line changes the first two:

```js
// @options: {"max_output_tokens": 10000, "timeout_ms": 60000}
```

- Output: about 10,000 tokens. The full text of longer output is saved to a temporary file.
- Time: 300 seconds.
- Memory: 256 MiB.
- Scripts at once: 2.
- `store()`: 256 Ki characters of JSON per value, 1 Mi in total.

## Models

`models` reaches classifier and image models:

- `models.getAvailableOfType(type, provider?)` lists the ones you have credentials for. `type` is `"chat"`, `"image"`, or `"classifier"`.
- `models.getModelsOfType(type, provider?)` lists all of them.
- `models.getModelOfType(type, provider, id)` returns one, or `undefined`.

These calls send data to the model's provider and can cost money. They are not tool calls, so the permission gate does not ask about them separately from the script. At most 4 run at once. They do not reject when the provider fails: check `stopReason` (`"stop"`, `"error"`, or `"aborted"`) and `errorMessage`. Wrong arguments do reject.

### Classify

```js
const [model] = await models.getAvailableOfType("classifier");
const result = await models.classify(model, {
	state: { line: "Failed password for root" },
	questions: {
		kind: {
			type: "choice",
			instructions: "What does the line describe?",
			criteria: { login: "A login attempt", other: "Anything else" },
		},
	},
});
return result.stopReason === "stop" ? result.answers : result.errorMessage;
```

`state` is an object. `images` is an optional list of `{ type: "image", data, mimeType }` with base64 `data`. `questions` needs at least one entry, each with `instructions` and:

| `type` | `criteria` |
|---|---|
| `choice` | An object from each label to its meaning |
| `score` | A list of levels, lowest first |
| `bool` | `{ true: "…", false: "…" }` |

An answer is a model's inference, not an observation or a finding.

### Generate images

```js
const [model] = await models.getAvailableOfType("image");
const result = await models.generateImages(
	model,
	{ input: [{ type: "text", text: "A simple network diagram" }] },
	{ aspectRatio: "16:9" },
);
for (const block of result.output) if (block.type === "image") image(block);
```

`input` can also hold image blocks as references. The only options are `aspectRatio` and `size`, both text; what they accept depends on the model. Never present a generated image as evidence.
