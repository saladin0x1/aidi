/**
 * Runs a read-only scan tool (ripgrep or fd) inside a macOS Seatbelt sandbox, so a tool that reads hostile
 * files can do no more than read the one folder it was pointed at (B28; the containment plane of ADR 0003,
 * scoped to the case folder by ADR 0009). `rg` and `fd` open evidence-controlled files with all of the user's
 * rights, and the gate only checks the requested path, so this sandbox is the enforcement behind that check.
 *
 * The profile refuses everything by default: no network, no writing, no other program, and reading only the
 * system libraries the binary links, the binary itself, and the folder to search. Paths are passed as
 * sandbox-exec parameters, never written into the profile text, so a crafted path cannot alter the profile.
 *
 * Off macOS (where Aïdi is not supported) the command is returned unwrapped.
 */
import { existsSync, realpathSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface SandboxedCommand {
	/** The program to spawn. */
	readonly command: string;
	/** Its arguments. */
	readonly args: readonly string[];
}

/**
 * The read-only scan sandbox. Paths come in as parameters: BIN (the tool), BIN_DIR (where it and any
 * libraries it ships live), and ROOT (the folder it may read).
 */
export function readScanProfile(): string {
	return [
		"(version 1)",
		// Everything not listed is refused: the network, writing, other programs, other services.
		"(deny default)",
		// `(deny default)` does not cover these three (see S4 to S6 in xonsh.ts).
		"(deny process-info*)",
		"(deny ipc-sysv*)",
		"(deny iokit-get-properties)",
		// Launch only the scan tool itself; it never spawns anything else.
		'(allow process-exec (literal (param "BIN")))',
		'(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "kern.os") (sysctl-name "kern.version"))',
		"(allow file-read-metadata)",
		// Read only: the binary and the libraries it links (system libraries and the usual package-manager
		// prefixes, where a Homebrew ripgrep finds its pcre2), its own directory, and the folder to search.
		// Nothing else, so evidence and user files outside the search folder stay closed.
		'(allow file-read* (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share")',
		'  (literal "/dev/urandom") (subpath "/usr/local") (subpath "/opt/homebrew") (subpath "/opt/local")',
		'  (subpath (param "BIN_DIR")) (subpath (param "ROOT")))',
		"",
	].join("\n");
}

/** Resolve a bare tool name (as found on PATH) to an absolute path; an absolute path passes through. */
function resolveBinary(binPath: string): string {
	if (binPath.includes("/")) return binPath;
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, binPath);
		if (existsSync(candidate)) return candidate;
	}
	return binPath;
}

/** Canonicalize a path so it matches how Seatbelt and the tool itself see it (for example /tmp -> /private/tmp). */
function canonical(pathname: string): string {
	try {
		return realpathSync(pathname);
	} catch {
		return pathname;
	}
}

/**
 * Wrap a read-only scan so it runs in the sandbox. `readRoot` is the directory the tool may read: the search
 * directory, or, for a single-file search, that file's directory. On a platform without sandbox-exec the
 * command is returned unchanged.
 */
export function sandboxedReadScan(binPath: string, binArgs: readonly string[], readRoot: string): SandboxedCommand {
	if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) {
		return { command: binPath, args: binArgs };
	}
	const binReal = canonical(resolveBinary(binPath));
	const rootReal = canonical(readRoot);
	const parameters = ["-D", `BIN=${binReal}`, "-D", `BIN_DIR=${dirname(binReal)}`, "-D", `ROOT=${rootReal}`];
	return {
		command: SANDBOX_EXEC,
		args: ["-p", readScanProfile(), ...parameters, binReal, ...binArgs],
	};
}
