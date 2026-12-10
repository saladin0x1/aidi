import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { VmdCapabilities } from "@aidi/tool-adapters";
import { describe, expect, test } from "vitest";
import { CliError } from "../src/cli-error.ts";
import { renderCapabilities, runVmCapabilities } from "../src/commands/vm.ts";

const HELPER = fileURLToPath(new URL("../../vmd/bin/aidi-vmd", import.meta.url));

const INTEL: VmdCapabilities = {
	protocol: "aidi-vmd/1",
	helper: { version: "0.1.0", commit: "39763f3" },
	host: { arch: "x86_64", translated: false, model: "MacBookPro16,2", macos: "15.7.7", cpuCount: 8, memoryBytes: 17179869184 },
	virtualization: { supported: true, entitled: true, maxCPUs: 64, minMemoryBytes: 4194304, maxMemoryBytes: 17179869184 },
	features: {
		linuxGuests: true,
		efiBoot: true,
		vsock: true,
		fileHandleNetwork: true,
		macOSGuests: false,
		saveRestore: false,
		rosetta: "not-supported",
		nestedVirtualization: false,
	},
};

describe("aidi vm capabilities", () => {
	test("renders a deterministic report with platform limits explained", () => {
		const text = renderCapabilities(INTEL);
		expect(text).toBe(renderCapabilities(INTEL));
		expect(text).toContain("aidi-vmd 0.1.0 (39763f3), protocol aidi-vmd/1");
		expect(text).toContain("MacBookPro16,2, x86_64, macOS 15.7.7, 8 CPUs, 16.0 GiB");
		expect(text).toContain("supported, entitled");
		expect(text).toContain("up to 64 vCPUs, 4 MiB to 16.0 GiB guest memory");
		expect(text).toContain("macOS guests            no (Apple silicon only)");
		expect(text).toContain("Rosetta for Linux       not supported");
		expect(text).not.toContain("notes");
	});

	test("warns about an unentitled, translated, or dirty helper", () => {
		const text = renderCapabilities({
			...INTEL,
			helper: { version: "0.1.0", commit: "39763f3-dirty" },
			host: { ...INTEL.host, translated: true },
			virtualization: { ...INTEL.virtualization, supported: false, entitled: false },
		});
		expect(text).toContain("not supported, NOT entitled");
		expect(text).toContain("cannot run virtual machines");
		expect(text).toContain("lacks the virtualization entitlement");
		expect(text).toContain("under Rosetta");
		expect(text).toContain("uncommitted changes (-dirty)");
	});

	test("fails closed with a build hint when the helper is missing", async () => {
		const run = runVmCapabilities("/nonexistent/aidi-vmd", { json: false });
		await expect(run).rejects.toBeInstanceOf(CliError);
		await expect(run).rejects.toThrow(/scripts\/build-vmd.zsh/);
	});

	test.skipIf(!existsSync(HELPER))("reports this Mac through the real helper", async () => {
		const parsed = JSON.parse(await runVmCapabilities(HELPER, { json: true })) as VmdCapabilities;
		expect(parsed.protocol).toBe("aidi-vmd/1");
		expect(parsed.host.arch).toBe(process.arch === "arm64" ? "arm64" : "x86_64");
		expect(await runVmCapabilities(HELPER, { json: false })).toContain("features (as reported");
	});
});

if (!existsSync(HELPER)) {
	console.warn(`vm.test.ts: skipping the real-helper test: ${HELPER} is missing (run scripts/build-vmd.zsh)`);
}
