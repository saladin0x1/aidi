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
		// Several features listen to the same event; a test calls them as one and gets the last answer.
		on: (event: string, handler: (...args: unknown[]) => unknown) => {
			const earlier = handlers.get(event) as typeof handler | undefined;
			handlers.set(
				event,
				earlier === undefined
					? handler
					: async (...args: unknown[]) => {
							const first = await earlier(...args);
							return (await handler(...args)) ?? first;
						},
			);
		},
		registerTool: (tool: { name: string }) => void tools.set(tool.name, tool),
		registerCommand: (name: string, options: unknown) => void commands.set(name, options),
		registerFlag: () => {},
		registerMessageRenderer: () => {},
		sendMessage: () => {},
	};
	return { api, handlers, tools, commands };
}
