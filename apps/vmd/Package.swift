// swift-tools-version:5.9
// aidi-vmd: the only Aïdi component that uses Virtualization.framework (ADR 0006).
// No third-party dependencies. Build and sign with scripts/build-vmd.zsh.
import PackageDescription

let package = Package(
	name: "aidi-vmd",
	platforms: [.macOS(.v13)],
	targets: [
		.executableTarget(
			name: "aidi-vmd",
			path: "Sources/aidi-vmd",
			linkerSettings: [.linkedFramework("Virtualization"), .linkedFramework("Security")]
		),
	]
)
