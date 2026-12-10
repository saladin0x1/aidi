// Default build information. scripts/build-vmd.zsh generates
// BuildInfo.generated.swift with the real version and git commit and compiles
// with AIDI_BUILDINFO, which replaces these values. A plain `swift build`
// keeps them, so an unofficial build is visible as such in every tool run.
#if !AIDI_BUILDINFO
enum BuildInfo {
	static let version = "0.1.0"
	static let commit = "unknown (not built with scripts/build-vmd.zsh)"
}
#endif
