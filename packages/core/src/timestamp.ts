/**
 * Normalized forensic timestamps, after dfdatetime.
 *
 * A forensic timestamp keeps the raw recorded value, the precision the source
 * actually had, and where the timezone interpretation came from. The
 * normalized epoch is used for ordering only; the raw value is the evidence.
 * Normalizing to UTC never erases the original.
 */

export type TimestampPrecision =
	| "year"
	| "month"
	| "date"
	| "second"
	| "millisecond"
	| "microsecond"
	| "nanosecond";

const PRECISIONS: readonly TimestampPrecision[] = [
	"year",
	"month",
	"date",
	"second",
	"millisecond",
	"microsecond",
	"nanosecond",
];

export interface ForensicTimestamp {
	/** Normalized UTC milliseconds, for ordering. */
	readonly epochMs: number;
	/** The granularity the source actually recorded. */
	readonly precision: TimestampPrecision;
	/**
	 * Where the timezone interpretation came from, e.g.
	 * `artifact:embedded`, `system:Europe/Paris`, `assumed:UTC`.
	 */
	readonly timezoneSource: string;
	/** The original value exactly as recorded. */
	readonly raw: string;
}

export function forensicTimestamp(input: {
	epochMs: number;
	precision: TimestampPrecision;
	timezoneSource: string;
	raw: string;
}): ForensicTimestamp {
	if (!Number.isFinite(input.epochMs)) {
		throw new RangeError(`Timestamp epochMs must be finite, got ${input.epochMs}`);
	}
	if (!PRECISIONS.includes(input.precision)) {
		throw new TypeError(`Unknown timestamp precision: ${input.precision}`);
	}
	if (input.timezoneSource.length === 0) {
		throw new TypeError("Timestamp timezoneSource must not be empty");
	}
	if (input.raw.length === 0) {
		throw new TypeError("Timestamp raw value must not be empty");
	}
	return { ...input };
}

/** A system-time timestamp for records the harness itself creates. */
export function systemTimestamp(epochMs: number): ForensicTimestamp {
	return forensicTimestamp({
		epochMs,
		precision: "millisecond",
		timezoneSource: "system:UTC",
		raw: new Date(epochMs).toISOString(),
	});
}

/**
 * Renders a timestamp for reports: ISO 8601 UTC plus precision, timezone
 * source, and the preserved raw value.
 */
export function formatTimestamp(ts: ForensicTimestamp): string {
	const iso = new Date(ts.epochMs).toISOString();
	return `${iso} (precision=${ts.precision}, tz=${ts.timezoneSource}, raw=${ts.raw})`;
}

/** Chronological comparison; stable on equal epochs. */
export function compareTimestamps(a: ForensicTimestamp, b: ForensicTimestamp): number {
	return a.epochMs - b.epochMs;
}
