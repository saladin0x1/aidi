# Extensions

An extension is a TypeScript or JavaScript file that adds tools, commands, or interface parts. The `aidi` launcher turns discovery off, so name the file:

```text
aidi --extension ./my-extension.ts
```

If it registers a tool, also name the tool: `--tools +my_tool`.

**An extension runs with your full permissions, outside any sandbox.** Load only code you have read, and never one that came with evidence.

## Example

```ts
export default function (pi) {
	pi.registerCommand("hello", {
		description: "Say hello",
		handler: async (_args, ctx) => ctx.ui.notify("Hello", "info"),
	});

	pi.on("tool_call", async (event) => {
		if (event.toolName === "bash") return { block: true, reason: "bash is not used here" };
	});
}
```

The API is defined in `src/core/extensions/types.ts` (`ExtensionAPI`), which is the full reference. The most used parts are `registerTool`, `registerCommand`, `registerProvider`, [`registerVirtualModel`](virtual-models.md), `registerMcpServer`, and `on(event, handler)`. Useful events include `session_start`, `session_shutdown`, `tool_call`, `tool_result`, and `turn_end`.

## Built-in features

Aïdi's permission gate, xonsh and VM tools, and VM panel are in `src/extensions/aidi/`. They use the same API but are required: they load first in every session and cannot be replaced or turned off (ADR 0010). An extension can block more tool calls, but cannot approve one that the gate refused.

Code mode, tool search, and MCP support are built in too, and an extension that registers the same feature replaces them.
