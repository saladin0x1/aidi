/**
 * `aidi vm ssh`: opens a shell in a running guest, in this terminal (ADR 0017).
 * The guest has no network and no password; the way in is a socket file that
 * only this user can open.
 */
import { spawnSync } from "node:child_process";
import { type GuestShell, listGuestShells, SSH_PATH, shellArguments, waitForShell } from "@aidi/tool-adapters";
import { CliError } from "../cli-error.ts";

const BOOT_LIMIT_MS = 60_000;

/** The guest the user means. Without a name there must be exactly one. */
export function chooseShell(shells: readonly GuestShell[], name: string | undefined): GuestShell {
	const names = shells.map(({ vm }) => vm).join(", ");
	if (shells.length === 0) throw new CliError("no VM is running; ask Aïdi for one, or run: aidi vm window ubuntu-24.04");
	if (name === undefined && shells.length > 1) throw new CliError(`name one of the running VMs: ${names}`);
	const shell = name === undefined ? shells[0] : shells.find(({ vm }) => vm === name);
	if (!shell) throw new CliError(`no running VM ${name} (running: ${names})`);
	return shell;
}

/** Returns the exit code of the shell. */
export async function runVmSsh(args: readonly string[], homeDir: string, print: (line: string) => void): Promise<number> {
	const [name, ...extra] = args;
	if (name?.startsWith("-") || extra.length > 0) throw new CliError("usage: aidi vm ssh [vm]");
	const shell = chooseShell(listGuestShells(homeDir), name);
	print(`${shell.vm}: connecting. Leave with Ctrl+B, then D; the VM keeps running.`);
	const answer = await waitForShell(shell, BOOT_LIMIT_MS);
	if (answer === "gone") throw new CliError(`${shell.vm} is not running any more`);
	if (answer === "no answer") throw new CliError(`${shell.vm} offers no shell; make its image again with: aidi vm image bake ubuntu-24.04`);
	// The guest may not know the user's terminal by name, and every terminal understands this one.
	const env = { ...process.env, TERM: "xterm-256color" };
	return spawnSync(SSH_PATH, shellArguments(shell), { stdio: "inherit", env }).status ?? 130;
}
