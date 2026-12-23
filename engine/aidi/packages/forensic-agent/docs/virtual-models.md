# Virtual Models

A virtual model appears in `/model` like any other, but sends each request to a real model that its router picks. [Extensions](extensions.md) add them:

```ts
export default function (pi) {
	pi.registerVirtualModel({
		provider: "router",
		id: "auto",
		name: "Auto",
		route(request, ctx) {
			const id = request.reason === "user" ? "large-model" : "small-model";
			const model = ctx.modelRegistry.find("openrouter", id);
			if (!model) throw new Error(`Model ${id} is not available`);
			return { model, thinkingLevel: "off" };
		},
	});
}
```

Replace the two IDs with models you can use.

- `request.reason` is `user` (after your message), `continuation` (for example after tool results), `retry`, or `direct` (outside the conversation, such as a compaction summary).
- `request.previous` is the model that last answered; `request.failed` describes the failure for a `retry`.
- Returning `state` saves a JSON value on the session branch, given back as `request.state`. It is ignored for `direct` requests.
- `thinkingLevels`, `contextWindow`, `maxTokens`, and `input` describe the entry before the first answer.

The router must return a real model that has credentials. The session records which model answered. A route can send the conversation to a different provider, so the note on [what leaves the Mac](providers.md#what-leaves-the-mac) applies to every model it can pick.
