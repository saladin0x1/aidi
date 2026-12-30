import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { GuestSession } from "../src/guest-session.ts";
import { listGuestShells, shellArguments, waitForShell } from "../src/guest-shell.ts";

const REAL = fileURLToPath(new URL("../../../apps/vmd/bin/aidi-vmd", import.meta.url));
let home: string;
let server: Server | undefined;
const socketOf = (vm: string) => join(home, "runs", vm, "ssh.sock");

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "aidi-shell-"));
});
afterEach(async () => {
	await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
	server = undefined;
	rmSync(home, { recursive: true, force: true });
});

test("waits for a guest that is still booting, and sees when it is gone", async () => {
	mkdirSync(dirname(socketOf("vm-1")), { recursive: true });
	let calls = 0;
	// Like the helper: it hangs up until the guest's sshd is there.
	server = createServer((connection) => (++calls < 3 ? connection.destroy() : connection.write("SSH-2.0-test\r\n")));
	await new Promise<void>((resolve) => server?.listen(socketOf("vm-1"), resolve));
	const [shell] = listGuestShells(home);
	expect(shell?.vm).toBe("vm-1");
	expect(await waitForShell(shell!, 5000)).toBe("ready");
	expect(calls).toBe(3);
	expect(await waitForShell({ vm: "vm-2", socket: socketOf("vm-2") }, 5000)).toBe("gone");
});

test("offers a hostile guest nothing of the user's", () => {
	const shell = { vm: "vm-1", socket: "/tmp/it's 100% odd/ssh.sock" };
	// ssh itself says what it would do with these arguments.
	const settings = execFileSync("/usr/bin/ssh", ["-G", ...shellArguments(shell)], { encoding: "utf8" });
	for (const line of ["pubkeyauthentication false", "passwordauthentication no", "kbdinteractiveauthentication no", "identityagent none", "forwardagent no", "forwardx11 no", "clearallforwardings yes", "permitlocalcommand no", "userknownhostsfile /dev/null"]) {
		expect(settings.split("\n")).toContain(line);
	}
	const proxy = shellArguments(shell).find((argument) => argument.startsWith("ProxyCommand="))!.slice("ProxyCommand=/usr/bin/nc -U ".length);
	expect(execFileSync("/bin/sh", ["-c", `printf %s ${proxy.replaceAll("%%", "%")}`], { encoding: "utf8" })).toBe(shell.socket);
});

describe.skipIf(!existsSync(REAL))("with the real helper and a blank disk", () => {
	test("only this user can open the socket, and it goes away with the guest", async () => {
		const image = "a".repeat(64);
		const dir = join(home, "images", image);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "disk.raw"), Buffer.alloc(1024 * 1024));
		chmodSync(join(dir, "disk.raw"), 0o444);
		const source = { url: "https://images.invalid/a", format: "qcow2", bytes: 1, sha256: image, obtained: "local-file", hashOrigin: "test" };
		writeFileSync(join(dir, "manifest.json"), JSON.stringify({
			schemaVersion: 1, recipe: "blank", release: "1", publisher: "test", arch: process.arch === "arm64" ? "arm64" : "x86_64", source,
			disk: { file: "disk.raw", bytes: 1024 * 1024, sha256: image }, bakedAt: "2026-12-30", bakedBy: { aidi: "0", node: "0" },
		}));
		const session = new GuestSession({ helperPath: REAL, homeDir: home });
		try {
			const { vm } = await session.start("blank");
			await expect.poll(() => listGuestShells(home), { timeout: 10_000 }).toHaveLength(1);
			expect(statSync(socketOf(vm)).mode & 0o777).toBe(0o600);
			expect(statSync(dirname(socketOf(vm))).mode & 0o777).toBe(0o700);
			// A guest without a system powers off by itself, and its socket must go with it.
			await expect.poll(() => listGuestShells(home), { timeout: 10_000 }).toEqual([]);
			expect(session.guest(vm).state).toBe("stopped");
			expect(await waitForShell({ vm, socket: socketOf(vm) }, 1000)).toBe("gone");
		} finally {
			await session.close();
		}
	}, 30_000);
});
