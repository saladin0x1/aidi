/**
 * Upstream Pi resolved real credentials from ~/.pi/agent/auth.json here, made live model calls with
 * them, and wrote the file back. Aïdi's tests must not use real credentials or touch a Pi
 * installation (AGENTS.md), so no provider ever resolves and the live OAuth tests are skipped.
 */
export async function resolveApiKey(_provider: string): Promise<string | undefined> {
	return undefined;
}
