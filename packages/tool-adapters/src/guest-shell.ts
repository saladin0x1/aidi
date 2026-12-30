/**
 * A shell for the user in a running guest (ADR 0017). The helper passes the
 * guest's sshd on as a socket file in the run folder; this finds that file and
 * builds the `ssh` command for it. The agent has no tool for this.
 */
import { existsSync, readdirSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const SSH_PATH = "/usr/bin/ssh";

export interface GuestShell {
	readonly vm: string;
	readonly socket: string;
}

/** Guests that offer a shell, from every session of this user. A killed helper can leave a dead one. */
export function listGuestShells(homeDir: string): GuestShell[] {
	const runs = join(homeDir, "runs");
	return (existsSync(runs) ? readdirSync(runs).sort() : [])
		.map((vm) => ({ vm, socket: join(runs, vm, "ssh.sock") }))
		.filter(({ socket }) => existsSync(socket));
}

/** Waits until the guest's sshd answers. It is "gone" when no helper owns the guest any more. */
export async function waitForShell({ socket }: GuestShell, limitMs: number): Promise<"ready" | "gone" | "no answer"> {
	const deadline = Date.now() + limitMs;
	while (Date.now() < deadline) {
		const answer = await new Promise<"ready" | "gone" | "closed">((resolve) => {
			const connection = createConnection(socket);
			connection.setTimeout(5000, () => connection.destroy());
			connection.once("data", (data) => {
				resolve(data.toString("latin1").startsWith("SSH-") ? "ready" : "closed");
				connection.destroy();
			});
			// Only a refused or missing socket means that no helper is there. While the guest boots,
			// the helper takes the call and hangs up, which can also arrive as an error.
			connection.once("error", ({ code }: NodeJS.ErrnoException) => resolve(code === "ECONNREFUSED" || code === "ENOENT" ? "gone" : "closed"));
			connection.once("close", () => resolve("closed"));
		});
		if (answer !== "closed") return answer;
		await sleep(250);
	}
	return "no answer";
}

/**
 * Arguments for `ssh`. The guest is hostile, so it gets nothing of the user's:
 * no settings, keys, agent, or forwarding, and it cannot ask for a password.
 * Its host key is new on every boot and proves nothing; the socket file does.
 */
export function shellArguments({ vm, socket }: GuestShell): string[] {
	const quoted = `'${socket.replaceAll("'", "'\\''").replaceAll("%", "%%")}'`;
	const options = {
		ProxyCommand: `/usr/bin/nc -U ${quoted}`,
		StrictHostKeyChecking: "no",
		UserKnownHostsFile: "/dev/null",
		GlobalKnownHostsFile: "/dev/null",
		PubkeyAuthentication: "no",
		PasswordAuthentication: "no",
		KbdInteractiveAuthentication: "no",
		IdentityAgent: "none",
		ForwardAgent: "no",
		ForwardX11: "no",
		ClearAllForwardings: "yes",
		PermitLocalCommand: "no",
		LogLevel: "ERROR",
	};
	return [
		"-F", "/dev/null",
		...Object.entries(options).flatMap(([name, value]) => ["-o", `${name}=${value}`]),
		"-t", `root@${vm}`,
		// The VM's screen is in the same session, so its window shows what is done here.
		"tmux -u new-session -A -s aidi",
	];
}
