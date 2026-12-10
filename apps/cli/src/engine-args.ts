/**
 * Arguments the composition root forces onto every agent-harness launch.
 *
 * The inherited engine reads AGENTS.md / CLAUDE.md from the launch folder and
 * every ancestor and injects them into the system prompt as trusted project
 * instructions, without a trust check. In a forensic lab the launch folder may
 * be (or sit inside) hostile evidence such as an extracted archive or a cloned
 * sample repository, so a planted file would gain system-prompt authority.
 * Aïdi therefore never loads project context files.
 */

/** Flags prepended to every engine invocation that can start an agent session. */
export const HARDENED_ENGINE_FLAGS: readonly string[] = ["--no-context-files"];

/**
 * The engine recognizes these subcommands only as the leading arguments, so a
 * prepended flag would turn them into a chat message. None of them starts an
 * agent session or loads context files, so they pass through unchanged.
 */
function isSessionlessSubcommand(args: readonly string[]): boolean {
	if (args[0] === "mcp") return true;
	return args[0] === "auth" && (args[1] === "login" || args[1] === "logout");
}

/** The argument vector handed to the engine CLI for a user's `aidi …` call. */
export function engineArgs(args: readonly string[]): string[] {
	if (isSessionlessSubcommand(args)) return [...args];
	return [...HARDENED_ENGINE_FLAGS, ...args];
}
