import { AIDI_ATTRIBUTION, type ClientIdentity } from "@aidi/ai";
import { VERSION } from "../config.ts";

/**
 * How Aïdi's requests identify it to providers: a detailed `User-Agent` with Aïdi's version, and attribution to
 * Aïdi as a CLI agent.
 */
export function getClientIdentity(): ClientIdentity {
	return {
		userAgent: "detailed",
		version: VERSION,
		attribution: AIDI_ATTRIBUTION,
	};
}
