/**
 * Tool permission policy: the engine-independent accept/ask/refuse decision.
 *
 * This is an intent policy, not an operating-system sandbox. Rules over shell
 * command text are useful for reducing approval fatigue, but they are not a
 * security boundary: wrappers, alternate paths, interpreters, and shell
 * syntax can change semantics without changing an apparent prefix. Forensic
 * hard floors belong in typed adapters and containment boundaries that know
 * the evidence item, resolved path, argv, network destination, and execution
 * environment.
 */
import { systemTimestamp } from "./timestamp.ts";

export type PermissionEffect = "allow" | "ask" | "deny";

/** One saved intent rule. Pattern semantics are documented by matchesRule. */
export interface PermissionRule {
	readonly tool: string;
	readonly pattern: string;
	readonly effect: PermissionEffect;
	readonly createdAt?: string;
}

export interface PermissionPolicy {
	readonly schemaVersion: 1;
	readonly rules: readonly PermissionRule[];
}

/** A tool invocation the policy is asked about. */
export interface PermissionRequest {
	readonly tool: string;
	/** Full command text for shell tools. */
	readonly command?: string;
	/** Requested path for file tools. This is not necessarily canonical. */
	readonly path?: string;
	/** What a VM or task tool acts on, or a mark for a background xonsh run. */
	readonly resource?: string;
}

export type PermissionDecision =
	| { readonly effect: "allow"; readonly via: "rule" | "default" }
	| {
			readonly effect: "deny";
			readonly reason: string;
			readonly via: "command-guard" | "rule" | "default";
	  }
	| { readonly effect: "ask"; readonly via: "rule" | "default" };

export const POLICY_SCHEMA_VERSION = 1;

/** Tools that need no question by default: they observe, or end a task this conversation started. */
const DEFAULT_ALLOWED: ReadonlySet<string> = new Set([
	"read",
	"grep",
	"find",
	"ls",
	"vm_list",
	"vm_log",
	"vm_panel",
	"plan_panel",
	"task_list",
	"task_output",
	"task_stop",
	"score_file",
	"ida_reference",
	"ida_close",
	// They write only in the case, and what they may say is checked (ADR 0018).
	"finding_add",
	"report_write",
]);

/**
 * Best-effort shell-text guards retained for immediate catastrophic-command
 * feedback in the prototype TUI. They deliberately over-match, are bypassable,
 * and MUST NOT be described as forensic hard floors. Typed adapters and an OS
 * containment boundary are the authoritative controls.
 */
const SHELL_TEXT_GUARDS: ReadonlyArray<{ readonly tool: string; readonly needle: string; readonly reason: string }> = [
	{ tool: "bash", needle: "rm -rf /", reason: "command guard refused text containing rm -rf /" },
	{ tool: "bash", needle: "rm -rf ~", reason: "command guard refused text containing rm -rf ~" },
	{ tool: "bash", needle: "rm -rf $HOME", reason: "command guard refused text containing rm -rf $HOME" },
];

const SHELL_OPERATORS = /&&|\|\||;|\||\n/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Splits the subset of compound syntax understood by the intent matcher. */
function subcommands(command: string): readonly string[] {
	return command
		.split(SHELL_OPERATORS)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

/**
 * Whether an intent rule matches a request.
 *
 * - Shell tools: prefix matching over command text. A trailing ` *` also
 *   matches the bare command; `npm test *` covers `npm test` and
 *   `npm test --watch`. A raw trailing `*` is a raw prefix.
 * - File tools: the same lexical prefix behavior applies to the requested
 *   path. It does not resolve traversal or symlinks.
 * - Bare `*`: matches the entire tool.
 *
 * These semantics are convenience matching only. Callers must not use them
 * to claim evidence immutability, execution containment, or egress control.
 */
export function matchesRule(rule: PermissionRule, request: PermissionRequest): boolean {
	if (rule.tool !== "*" && rule.tool !== request.tool) return false;
	const target = request.command ?? request.path ?? request.resource ?? "";
	if (rule.pattern === "*") return true;
	if (rule.pattern.endsWith(" *")) {
		const bare = rule.pattern.slice(0, -2);
		return target === bare || target.startsWith(`${bare} `);
	}
	if (rule.pattern.endsWith("*")) return target.startsWith(rule.pattern.slice(0, -1));
	return target === rule.pattern;
}

/** Validates unknown persisted policy data. */
export function validatePolicy(value: unknown): asserts value is PermissionPolicy {
	if (!isRecord(value)) throw new TypeError("Policy must be an object");
	if (value.schemaVersion !== POLICY_SCHEMA_VERSION) {
		throw new TypeError(`Unsupported policy schema version: ${String(value.schemaVersion)}`);
	}
	if (!Array.isArray(value.rules)) throw new TypeError("Policy rules must be an array");

	for (const [index, candidate] of value.rules.entries()) {
		if (!isRecord(candidate)) throw new TypeError(`Rule ${index} must be an object`);
		if (typeof candidate.tool !== "string" || candidate.tool.length === 0) {
			throw new TypeError(`Rule ${index} tool must be a non-empty string`);
		}
		if (typeof candidate.pattern !== "string" || candidate.pattern.length === 0) {
			throw new TypeError(`Rule ${index} pattern must be a non-empty string`);
		}
		if (candidate.effect !== "allow" && candidate.effect !== "ask" && candidate.effect !== "deny") {
			throw new TypeError(`Rule ${index} effect must be allow, ask, or deny`);
		}
		if (candidate.createdAt !== undefined && typeof candidate.createdAt !== "string") {
			throw new TypeError(`Rule ${index} createdAt must be a string when present`);
		}
	}
}

/** Parses and validates a policy from JSON; throws on invalid input. */
export function parsePolicy(json: string): PermissionPolicy {
	const parsed: unknown = JSON.parse(json);
	validatePolicy(parsed);
	return parsed;
}

/** Serializes a policy in the package's stable presentation form. */
export function serializePolicy(policy: PermissionPolicy): string {
	validatePolicy(policy);
	return `${JSON.stringify(policy, null, "\t")}\n`;
}

/** Appends a timestamped rule; returns a new policy. */
export function addRule(policy: PermissionPolicy, rule: Omit<PermissionRule, "createdAt">): PermissionPolicy {
	validatePolicy(policy);
	return {
		schemaVersion: POLICY_SCHEMA_VERSION,
		rules: [...policy.rules, { ...rule, createdAt: systemTimestamp(Date.now()).raw }],
	};
}

/**
 * Evaluates command guard -> deny -> ask -> allow -> default.
 *
 * For compound command text, deny/ask match if any recognized subcommand
 * matches. Allow rules never auto-approve compounds because lexical prefix
 * matching cannot prove that every operation is covered.
 */
export function evaluatePermission(policy: PermissionPolicy, request: PermissionRequest): PermissionDecision {
	for (const guard of SHELL_TEXT_GUARDS) {
		if (request.tool === guard.tool && request.command?.includes(guard.needle)) {
			return { effect: "deny", reason: guard.reason, via: "command-guard" };
		}
	}

	const parts = request.command === undefined ? undefined : subcommands(request.command);
	for (const effect of ["deny", "ask", "allow"] as const) {
		for (const rule of policy.rules) {
			if (rule.effect !== effect) continue;
			const matched =
				parts === undefined
					? matchesRule(rule, request)
					: effect === "allow"
						? !SHELL_OPERATORS.test(request.command ?? "") && matchesRule(rule, request)
						: parts.some((part) => matchesRule(rule, { ...request, command: part }));
			if (!matched) continue;
			if (effect === "deny") {
				return {
					effect: "deny",
					reason: `blocked by rule: deny ${rule.tool} ${rule.pattern}`,
					via: "rule",
				};
			}
			return { effect, via: "rule" };
		}
	}

	if (DEFAULT_ALLOWED.has(request.tool)) return { effect: "allow", via: "default" };
	return { effect: "ask", via: "default" };
}

/** Missing policy files use no saved rules: reads allow; other actions ask. */
export const EMPTY_POLICY: PermissionPolicy = { schemaVersion: POLICY_SCHEMA_VERSION, rules: [] };
