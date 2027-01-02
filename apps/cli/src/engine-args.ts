/**
 * The hardened harness composition: what the composition root forces onto
 * every agent-harness launch.
 *
 * Aïdi does its forensic work by controlling disposable guests, so the agent
 * on the host is a controller and must not get a general-purpose host surface
 * by default. A launch therefore gets:
 *
 * - `--permission-gate`: the gate is part of the engine and always on (ADR
 *   0010); an engine build without it does not know this flag and refuses to
 *   start (the gate is not a sandbox, see ADR 0003);
 * - read-only built-in tools plus the sandboxed xonsh shell (ADR 0004)
 *   and the disposable-guest tools (ADR 0006), unless the operator names tools explicitly;
 * - no project context files: the inherited engine would inject AGENTS.md /
 *   CLAUDE.md from the launch folder and every ancestor as trusted
 *   instructions, and that folder may hold hostile evidence;
 * - no extension discovery and no MCP servers, so only what the composition
 *   root names is loaded;
 * - offline startup: no catalog refresh, update check, package update, or
 *   helper-binary download. Model provider calls are unaffected.
 */

/**
 * The default loadout: read-only built-ins, the sandboxed xonsh shell and its
 * background tasks (ADR 0012), the tools that save findings and write the report
 * (ADR 0018), and the disposable-guest tools. The gate
 * registers all but the built-ins inactive, so they
 * are on only because this list names them; `--tools -xonsh` turns one off.
 */
export const DEFAULT_TOOLS = "read,grep,find,ls,xonsh,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel,plan_panel";

/**
 * The engine recognizes these subcommands only as the leading arguments, so a
 * prepended flag would turn them into a chat message. None of them starts an
 * agent session, loads context files, or runs tools, so they pass through.
 */
export function isSessionlessSubcommand(args: readonly string[]): boolean {
	if (args[0] === "mcp" || args[0] === "config") return true;
	return args[0] === "auth" && (args[1] === "login" || args[1] === "logout");
}

/**
 * Whether the operator chose the tool loadout. The engine keeps only the last
 * `--tools` value, so Aïdi's default is added only when none is given; an
 * explicit list replaces it entirely. The permission gate still applies.
 */
function choosesTools(args: readonly string[]): boolean {
	return args.some((arg) => arg === "--tools" || arg === "-t" || arg === "--no-tools" || arg === "-nt");
}

/**
 * The engine applies a `--tools` value made only of `+name` / `-name` entries
 * to its own default list (read, bash, edit, write), so `--tools -ls` would
 * quietly hand out bash, edit, and write. Such a value is resolved here
 * against Aïdi's default loadout and passed on as an explicit list. Mixed
 * values and modifier patterns are passed through for the engine to reject.
 */
function resolveToolsValue(value: string): string {
	const entries = value
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
	const isModifier = (entry: string) => entry.startsWith("+") || entry.startsWith("-");
	if (entries.length === 0 || !entries.every(isModifier) || entries.some((entry) => entry.includes("*"))) {
		return value;
	}
	const tools = DEFAULT_TOOLS.split(",");
	for (const entry of entries) {
		const name = entry.slice(1);
		const index = tools.indexOf(name);
		if (entry.startsWith("+") && name.length > 0 && index === -1) tools.push(name);
		else if (entry.startsWith("-") && index !== -1) tools.splice(index, 1);
	}
	return tools.join(",");
}

/** The argument vector handed to the engine CLI for a user's `aidi …` call. */
export function engineArgs(args: readonly string[]): string[] {
	if (isSessionlessSubcommand(args)) return [...args];
	const hardened = [
		"--no-context-files",
		"--no-extensions",
		"--no-mcp",
		"--offline",
		"--permission-gate",
	];
	if (!choosesTools(args)) hardened.push("--tools", DEFAULT_TOOLS);
	const user = args.map((arg, i) =>
		i > 0 && (args[i - 1] === "--tools" || args[i - 1] === "-t") ? resolveToolsValue(arg) : arg,
	);
	return [...hardened, ...user];
}
