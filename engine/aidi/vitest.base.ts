import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export const workspaceSourcePaths = {
	telemetryIndex: fileURLToPath(new URL("./packages/telemetry/src/index.ts", import.meta.url)),
	telemetryTesting: fileURLToPath(new URL("./packages/telemetry/src/testing/index.ts", import.meta.url)),
	mcpIndex: fileURLToPath(new URL("./packages/mcp/src/index.ts", import.meta.url)),
	mcpConfigSchema: fileURLToPath(new URL("./packages/mcp/src/config-schema.ts", import.meta.url)),
	mcpOAuth: fileURLToPath(new URL("./packages/mcp/src/oauth/index.ts", import.meta.url)),
	mcpTesting: fileURLToPath(new URL("./packages/mcp/src/testing/index.ts", import.meta.url)),
	aiIndex: fileURLToPath(new URL("./packages/ai/src/index.ts", import.meta.url)),
	aiCompat: fileURLToPath(new URL("./packages/ai/src/compat.ts", import.meta.url)),
	aiModels: fileURLToPath(new URL("./packages/ai/src/models.ts", import.meta.url)),
	aiOAuth: fileURLToPath(new URL("./packages/ai/src/oauth.ts", import.meta.url)),
	aiApi: fileURLToPath(new URL("./packages/ai/src/api", import.meta.url)),
	aiProviders: fileURLToPath(new URL("./packages/ai/src/providers", import.meta.url)),
	aiUtils: fileURLToPath(new URL("./packages/ai/src/utils", import.meta.url)),
	agentIndex: fileURLToPath(new URL("./packages/agent-core/src/index.ts", import.meta.url)),
	codemodeIndex: fileURLToPath(new URL("./packages/codemode/src/index.ts", import.meta.url)),
	codemodeDeclarations: fileURLToPath(new URL("./packages/codemode/src/declarations.ts", import.meta.url)),
	codemodeDiscovery: fileURLToPath(new URL("./packages/codemode/src/discovery.ts", import.meta.url)),
	codemodeSource: fileURLToPath(new URL("./packages/codemode/src/source.ts", import.meta.url)),
	codingAgentIndex: fileURLToPath(new URL("./packages/forensic-agent/src/index.ts", import.meta.url)),
	tuiIndex: fileURLToPath(new URL("./packages/tui/src/index.ts", import.meta.url)),
	aidiCoreIndex: fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
	aidiReportingIndex: fileURLToPath(new URL("../../packages/reporting/src/index.ts", import.meta.url)),
	aidiToolAdaptersIndex: fileURLToPath(new URL("../../packages/tool-adapters/src/index.ts", import.meta.url)),
} as const;

export default defineConfig({
	resolve: {
		alias: [
			{ find: /^@aidi\/telemetry$/, replacement: workspaceSourcePaths.telemetryIndex },
			{ find: /^@aidi\/telemetry\/testing$/, replacement: workspaceSourcePaths.telemetryTesting },
			{ find: /^@aidi\/mcp$/, replacement: workspaceSourcePaths.mcpIndex },
			{ find: /^@aidi\/mcp\/config-schema$/, replacement: workspaceSourcePaths.mcpConfigSchema },
			{ find: /^@aidi\/mcp\/oauth$/, replacement: workspaceSourcePaths.mcpOAuth },
			{ find: /^@aidi\/mcp\/testing$/, replacement: workspaceSourcePaths.mcpTesting },
			{ find: /^@aidi\/ai$/, replacement: workspaceSourcePaths.aiIndex },
			{ find: /^@aidi\/ai\/compat$/, replacement: workspaceSourcePaths.aiCompat },
			{ find: /^@aidi\/ai\/models$/, replacement: workspaceSourcePaths.aiModels },
			{ find: /^@aidi\/ai\/oauth$/, replacement: workspaceSourcePaths.aiOAuth },
			{
				find: /^@aidi\/ai\/utils\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiUtils}/$1.ts`,
			},
			{
				find: /^@aidi\/ai\/api\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiApi}/$1.ts`,
			},
			{
				find: /^@aidi\/ai\/providers\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiProviders}/$1.ts`,
			},
			{ find: /^@aidi\/agent-core$/, replacement: workspaceSourcePaths.agentIndex },
			{ find: /^@aidi\/codemode$/, replacement: workspaceSourcePaths.codemodeIndex },
			{ find: /^@aidi\/codemode\/declarations$/, replacement: workspaceSourcePaths.codemodeDeclarations },
			{ find: /^@aidi\/codemode\/discovery$/, replacement: workspaceSourcePaths.codemodeDiscovery },
			{ find: /^@aidi\/codemode\/source$/, replacement: workspaceSourcePaths.codemodeSource },
			{ find: /^@aidi\/tui$/, replacement: workspaceSourcePaths.tuiIndex },
			{ find: /^@aidi\/core$/, replacement: workspaceSourcePaths.aidiCoreIndex },
			{ find: /^@aidi\/reporting$/, replacement: workspaceSourcePaths.aidiReportingIndex },
			{ find: /^@aidi\/tool-adapters$/, replacement: workspaceSourcePaths.aidiToolAdaptersIndex },
		],
	},
});
