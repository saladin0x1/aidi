// What this Mac can do for Aïdi, reported to the harness (ADR 0005).
//
// Feature flags combine three facts: the CPU architecture this binary runs
// as, the macOS version, and what Virtualization.framework itself reports.
// Several features are compiled only for arm64 in the SDK (macOS guests,
// Rosetta for Linux, save/restore), so on Intel they are false by
// construction, not by guess.
import Foundation
import Security
import Virtualization

struct Capabilities: Encodable {
	struct Helper: Encodable {
		let version: String
		let commit: String
	}

	struct Host: Encodable {
		let arch: String
		let translated: Bool
		let model: String
		let macos: String
		let cpuCount: Int
		let memoryBytes: UInt64
	}

	struct Virtualization: Encodable {
		let supported: Bool
		let entitled: Bool
		let maxCPUs: Int
		let minMemoryBytes: UInt64
		let maxMemoryBytes: UInt64
	}

	struct Features: Encodable {
		let linuxGuests: Bool
		let efiBoot: Bool
		let vsock: Bool
		let fileHandleNetwork: Bool
		let macOSGuests: Bool
		let saveRestore: Bool
		let rosetta: String
		let nestedVirtualization: Bool
	}

	let `protocol`: String
	let helper: Helper
	let host: Host
	let virtualization: Virtualization
	let features: Features
}

private func sysctlString(_ name: String) -> String? {
	var size = 0
	guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
	var bytes = [CChar](repeating: 0, count: size)
	guard sysctlbyname(name, &bytes, &size, nil, 0) == 0 else { return nil }
	return String(cString: bytes)
}

private func sysctlInt32(_ name: String) -> Int32? {
	var value: Int32 = 0
	var size = MemoryLayout<Int32>.size
	guard sysctlbyname(name, &value, &size, nil, 0) == 0 else { return nil }
	return value
}

/// Whether this process carries the virtualization entitlement in its signature.
private func hasVirtualizationEntitlement() -> Bool {
	guard let task = SecTaskCreateFromSelf(nil) else { return false }
	let value = SecTaskCopyValueForEntitlement(task, "com.apple.security.virtualization" as CFString, nil)
	return (value as? Bool) == true
}

private func rosettaAvailability() -> String {
	#if arch(arm64)
	switch VZLinuxRosettaDirectoryShare.availability {
	case .installed: return "installed"
	case .notInstalled: return "not-installed"
	case .notSupported: return "not-supported"
	@unknown default: return "unknown"
	}
	#else
	return "not-supported"
	#endif
}

func detectCapabilities() -> Capabilities {
	let info = ProcessInfo.processInfo
	let version = info.operatingSystemVersion
	let atLeast = { (major: Int, minor: Int) in
		info.isOperatingSystemAtLeast(OperatingSystemVersion(majorVersion: major, minorVersion: minor, patchVersion: 0))
	}
	#if arch(arm64)
	let arch = "arm64"
	let isArm = true
	#else
	let arch = "x86_64"
	let isArm = false
	#endif

	let supported = VZVirtualMachine.isSupported
	var nested = false
	if #available(macOS 15, *) {
		nested = VZGenericPlatformConfiguration.isNestedVirtualizationSupported
	}

	return Capabilities(
		protocol: protocolName,
		helper: .init(version: BuildInfo.version, commit: BuildInfo.commit),
		host: .init(
			arch: arch,
			translated: sysctlInt32("sysctl.proc_translated") == 1,
			model: sysctlString("hw.model") ?? "unknown",
			macos: "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)",
			cpuCount: info.processorCount,
			memoryBytes: info.physicalMemory
		),
		virtualization: .init(
			supported: supported,
			entitled: hasVirtualizationEntitlement(),
			maxCPUs: VZVirtualMachineConfiguration.maximumAllowedCPUCount,
			minMemoryBytes: VZVirtualMachineConfiguration.minimumAllowedMemorySize,
			maxMemoryBytes: VZVirtualMachineConfiguration.maximumAllowedMemorySize
		),
		features: .init(
			linuxGuests: supported,
			efiBoot: supported && atLeast(13, 0),
			vsock: supported,
			fileHandleNetwork: supported,
			macOSGuests: supported && isArm && atLeast(12, 0),
			saveRestore: supported && isArm && atLeast(14, 0),
			rosetta: rosettaAvailability(),
			nestedVirtualization: supported && nested
		)
	)
}
