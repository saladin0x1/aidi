import type { InlineExtension } from "../core/extensions/types.ts";
import permissionGate from "./aidi/permission-gate.ts";
import codemodeExtension from "./codemode/index.ts";
import llamaExtension from "./llama/index.ts";
import mcpExtension from "./mcp/index.ts";
import toolSearchExtension from "./tool-search/index.ts";

/**
 * Aïdi's own features (ADR 0010): the permission gate, the xonsh and VM tools,
 * and the VM panel. They are not `builtin` or `replaceable`, so no setting,
 * `--no-extensions`, or other extension can leave them out, and a session does
 * not start if they fail to load.
 */
export const requiredExtensions: InlineExtension[] = [
	{ name: "aidi", factory: (pi) => permissionGate(pi), hidden: true },
];

export const builtInExtensions: InlineExtension[] = [
	{ name: "llama.cpp", factory: llamaExtension, builtin: true },
	// Replaceable: an extension that registers `codemode`, `tool_search`, or `/mcp` (such as a third-party
	// MCP extension) takes over instead of running alongside the built-in one.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true },
	{ name: "mcp", factory: mcpExtension, replaceable: true, builtin: true },
];
