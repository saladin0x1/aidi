import { expect, test } from "vitest";
import { chooseShell, runVmSsh } from "../src/commands/vm-ssh.ts";

const shell = (vm: string) => ({ vm, socket: `/nowhere/${vm}/ssh.sock` });

test("picks the only VM, and asks for a name when there are several", () => {
	expect(chooseShell([shell("vm-1")], undefined).vm).toBe("vm-1");
	expect(chooseShell([shell("vm-1"), shell("vm-2")], "vm-2").vm).toBe("vm-2");
	expect(() => chooseShell([], undefined)).toThrow("no VM is running");
	expect(() => chooseShell([shell("vm-1"), shell("vm-2")], undefined)).toThrow("vm-1, vm-2");
	expect(() => chooseShell([shell("vm-1")], "vm-9")).toThrow("no running VM vm-9");
});

test("refuses options, so nothing can be passed on to ssh", async () => {
	await expect(runVmSsh(["-oProxyCommand=x"], "/nowhere", () => {})).rejects.toThrow("usage:");
	await expect(runVmSsh(["vm-1", "id"], "/nowhere", () => {})).rejects.toThrow("usage:");
});
