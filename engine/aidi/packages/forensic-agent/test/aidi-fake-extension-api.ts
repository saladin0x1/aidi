/** Records what the gate registers, for tests that call it directly. */
export function fakeExtensionApi(): {
	api: any;
	handlers: Map<string, unknown>;
	tools: Map<string, unknown>;
	commands: Map<string, unknown>;
} {
	const handlers = new Map<string, unknown>();
	const tools = new Map<string, unknown>();
	const commands = new Map<string, unknown>();
	const api = {
		on: (event: string, handler: unknown) => void handlers.set(event, handler),
		registerTool: (tool: { name: string }) => void tools.set(tool.name, tool),
		registerCommand: (name: string, options: unknown) => void commands.set(name, options),
		registerFlag: () => {},
	};
	return { api, handlers, tools, commands };
}
