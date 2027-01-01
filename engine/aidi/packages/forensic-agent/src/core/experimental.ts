export function areExperimentalFeaturesEnabled(): boolean {
	return process.env.AIDI_EXPERIMENTAL === "1";
}
