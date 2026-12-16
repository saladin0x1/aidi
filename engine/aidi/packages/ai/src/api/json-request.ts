import type { AnyModel, ProviderRequestOptions } from "../types.ts";
import { headersToRecord, providerHeadersToRecord } from "../utils/headers.ts";
import { getIdentityHeaders } from "../utils/identity.ts";
import { retryProviderRequest } from "../utils/provider-retry.ts";

/** An HTTP failure in the shape `retryProviderRequest` and `normalizeProviderError` understand. */
export interface JsonHttpError extends Error {
	status: number | undefined;
	headers: Headers | undefined;
	body: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function httpError(label: string, response: Response, body: string): JsonHttpError {
	const error = new Error(`${label} returned ${response.status}`) as JsonHttpError;
	error.status = response.status;
	error.headers = response.headers;
	error.body = body;
	return error;
}

function timeoutError(timeoutMs: number): JsonHttpError {
	const error = new Error(`Request timed out after ${timeoutMs}ms`) as JsonHttpError;
	error.name = "TimeoutError";
	error.status = undefined;
	error.headers = undefined;
	error.body = "";
	return error;
}

/**
 * Posts one JSON provider request with bearer auth, `onPayload`/`onResponse` hooks, a fresh
 * timeout per attempt, and provider retries. Returns the parsed response body; throws on failure.
 * `noRetryStatuses` lists HTTP statuses that fail at once although they are normally retried.
 */
export async function postJsonRequest<TModel extends AnyModel>(
	label: string,
	url: URL,
	model: TModel,
	body: unknown,
	options: ProviderRequestOptions<TModel> | undefined,
	noRetryStatuses?: readonly number[],
): Promise<unknown> {
	if (!options?.apiKey) throw new Error(`No API key for provider: ${model.provider}`);
	const apiKey = options.apiKey;
	let payload = body;
	const transformed = await options.onPayload?.(payload, model);
	if (transformed !== undefined) payload = transformed;
	const requestFetch = options.fetch ?? globalThis.fetch;
	return retryProviderRequest(
		async () => {
			const timeoutSignal = options.timeoutMs !== undefined ? AbortSignal.timeout(options.timeoutMs) : undefined;
			const signal =
				options.signal && timeoutSignal
					? AbortSignal.any([options.signal, timeoutSignal])
					: (options.signal ?? timeoutSignal);
			try {
				const next = await requestFetch(url, {
					method: "POST",
					headers:
						providerHeadersToRecord(
							getIdentityHeaders(model, options.identity),
							{ authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
							model.headers,
							options.headers,
						) ?? {},
					body: JSON.stringify(payload),
					signal,
				});
				// Reported before the body is read, so a body that fails to arrive still reports its status.
				await options.onResponse?.({ status: next.status, headers: headersToRecord(next.headers) }, model);
				if (!next.ok) throw httpError(label, next, await next.text());
				return (await next.json()) as unknown;
			} catch (error) {
				if (timeoutSignal?.aborted && !options.signal?.aborted) throw timeoutError(options.timeoutMs!);
				throw error;
			}
		},
		{
			maxRetries: options.maxRetries ?? 2,
			maxRetryDelayMs: options.maxRetryDelayMs,
			signal: options.signal,
			noRetryStatuses,
		},
	);
}
