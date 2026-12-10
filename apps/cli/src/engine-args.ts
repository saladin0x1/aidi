/**
 * The hardened harness composition: what the composition root forces onto
 * every agent-harness launch.
 *
 * Aïdi does its forensic work by controlling disposable guests, so the agent
 * on the host is a controller and must not get a general-purpose host surface
 * by default. Until guest-control tools exist, a launch therefore gets:
 *
 * - the permission gate, always, as an explicit extension (intent policy and
 *   audit residue; it is not a sandbox, see ADR 0003);
 * - read-only built-in tools, unless the operator names tools explicitly;
 * - no project context files: the inherited engine would inject AGENTS.md /
 *   CLAUDE.md from the launch folder and every ancestor as trusted
 *   instructions, and that folder may hold hostile evidence;
 * - no extension discovery and no MCP servers, so only what the composition
 *   root names is loaded;
 * - offline startup: no catalog refresh, update check, package update, or
 *   helper-binary download. Model provider calls are unaffected.
 */

/** Read-only built-ins: the default loadout until guest-control tools exist. */
export const DEFAULT_TOOLS = "read,grep,find,ls";

export interface EngineLaunchOptions {
	/** Absolute path of the permission-gate extension source. */
	readonly permissionGatePath: string;
}

/**
 * The engine recognizes these subcommands only as the leading arguments, so a
 * prepended flag would turn them into a chat message. None of them starts an
 * agent session, loads context files, or runs tools, so they pass through.
 */
export function isSessionlessSubcommand(args: readonly string[]): boolean {
	if (args[0] === "mcp") return true;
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

/** The argument vector handed to the engine CLI for a user's `aidi …` call. */
export function engineArgs(args: readonly string[], options: EngineLaunchOptions): string[] {
	if (isSessionlessSubcommand(args)) return [...args];
	const hardened = [
		"--no-context-files",
		"--no-extensions",
		"--no-mcp",
		"--offline",
		"--extension",
		options.permissionGatePath,
	];
	if (!choosesTools(args)) hardened.push("--tools", DEFAULT_TOOLS);
	return [...hardened, ...args];
}
