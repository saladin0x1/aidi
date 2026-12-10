import { formatUserAgent } from "@aidi/ai";

/** Aïdi's `User-Agent` for its own network requests; the same detailed form aidi-ai sends to providers. */
export function getAidiUserAgent(version: string): string {
	return formatUserAgent({ userAgent: "detailed", version });
}
