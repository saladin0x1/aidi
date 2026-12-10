/**
 * `aidi vm …`: talks to the aidi-vmd helper (ADRs 0005 and 0006).
 *
 * Milestone 1 has one read-only command, `capabilities`, which reports what
 * this Mac and this helper build can do. It starts no virtual machine and
 * touches no case, so it writes no audit record.
 */
import { existsSync } from "node:fs";
import { startVmd, type VmdCapabilities, VmdError } from "@aidi/tool-adapters";
import { CliError } from "../cli-error.ts";

function gib(bytes: number): string {
	return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

function mib(bytes: number): string {
	return `${Math.round(bytes / 1024 ** 2)} MiB`;
}

function yesNo(value: boolean, whenNo?: string): string {
	return value ? "yes" : whenNo ? `no (${whenNo})` : "no";
}

/** Human-readable report. Pure: the same capabilities always render the same text. */
export function renderCapabilities(capabilities: VmdCapabilities): string {
	const { helper, host, virtualization: vz, features } = capabilities;
	const rosetta = { installed: "installed", "not-installed": "not installed", "not-supported": "not supported" }[
		features.rosetta
	];
	const lines = [
		`aidi-vmd ${helper.version} (${helper.commit}), protocol ${capabilities.protocol}`,
		"",
		`host      ${host.model}, ${host.arch}${host.translated ? " under Rosetta" : ""}, macOS ${host.macos}, ${host.cpuCount} CPUs, ${gib(host.memoryBytes)}`,
		`VZ        ${vz.supported ? "supported" : "not supported"}, ${vz.entitled ? "entitled" : "NOT entitled"} (com.apple.security.virtualization)`,
		`limits    up to ${vz.maxCPUs} vCPUs, ${mib(vz.minMemoryBytes)} to ${gib(vz.maxMemoryBytes)} guest memory`,
		"",
		"features (as reported; not proven by booting a guest)",
		`  linux guests            ${yesNo(features.linuxGuests)}`,
		`  EFI boot                ${yesNo(features.efiBoot)}`,
		`  vsock                   ${yesNo(features.vsock)}`,
		`  file-handle network     ${yesNo(features.fileHandleNetwork)}`,
		`  macOS guests            ${yesNo(features.macOSGuests, "Apple silicon only")}`,
		`  save and restore        ${yesNo(features.saveRestore, "Apple silicon, macOS 14 or later")}`,
		`  Rosetta for Linux       ${rosetta}`,
		`  nested virtualization   ${yesNo(features.nestedVirtualization)}`,
	];
	const notes: string[] = [];
	if (!vz.supported) notes.push("Virtualization.framework reports that this Mac cannot run virtual machines.");
	if (!vz.entitled) {
		notes.push("This helper binary lacks the virtualization entitlement and cannot start VMs; run scripts/build-vmd.zsh.");
	}
	if (host.translated) notes.push("The helper runs under Rosetta; build it natively for this Mac.");
	if (helper.commit.endsWith("-dirty")) notes.push("The helper was built from uncommitted changes (-dirty).");
	if (notes.length > 0) lines.push("", "notes", ...notes.map((note) => `  ${note}`));
	return lines.join("\n");
}

/** Starts the helper, asks for capabilities, and stops it again. */
export async function runVmCapabilities(helperPath: string, options: { readonly json: boolean }): Promise<string> {
	if (!existsSync(helperPath)) {
		throw new CliError(`aidi-vmd is not built: ${helperPath} (run scripts/build-vmd.zsh)`);
	}
	let client: Awaited<ReturnType<typeof startVmd>> | undefined;
	try {
		client = await startVmd(helperPath);
		const capabilities = await client.capabilities();
		return options.json ? JSON.stringify(capabilities, null, 2) : renderCapabilities(capabilities);
	} catch (error) {
		if (error instanceof VmdError) {
			const stderr = error.stderr ? `\nhelper stderr: ${error.stderr}` : "";
			throw new CliError(`aidi-vmd ${error.stage} error: ${error.message}${stderr}`);
		}
		throw error;
	} finally {
		await client?.close();
	}
}
