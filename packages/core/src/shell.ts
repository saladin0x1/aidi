/**
 * Structural shell policy: judge a parsed command, never its raw text.
 *
 * A shell adapter (for example the xonsh runner) parses a command once and
 * reports its structure: the commands it would run, their arguments, and
 * every construct that hides what runs (Python code, nested command
 * substitution, redirects, dynamic arguments). This module validates that
 * report and decides allow, ask, or deny from it.
 *
 * This is still intent policy, not containment (ADR 0003, ADR 0004). An
 * approved command runs inside the adapter's operating-system sandbox, which
 * remains the authoritative boundary for files, network, and execution.
 */
import type { PermissionDecision, PermissionPolicy, PermissionRule } from "./policy.ts";

export type ShellArgument =
	| { readonly kind: "literal"; readonly value: string }
	| { readonly kind: "dynamic"; readonly source: string }
	| { readonly kind: "redirect"; readonly source: string };

export interface ShellCommand {
	readonly argv: readonly ShellArgument[];
}

export type ShellFeature =
	| "pipe"
	| "background"
	| "redirect"
	| "nested-command"
	| "dynamic-argument"
	| "unrecognized";

export type ShellStatement =
	| {
			readonly kind: "commands";
			readonly operators: readonly ("and" | "or")[];
			readonly commands: readonly ShellCommand[];
			readonly features: readonly ShellFeature[];
	  }
	| { readonly kind: "python"; readonly node: string; readonly source: string };

export type ShellAnalysis =
	| {
			readonly ok: true;
			readonly interpreter: string;
			readonly version: string;
			readonly statements: readonly ShellStatement[];
	  }
	| { readonly ok: false; readonly error: string };

export interface ShellDecision {
	readonly decision: PermissionDecision;
	/** Human-readable reasons, shown when asking and recorded nowhere else. */
	readonly reasons: readonly string[];
}

const FEATURES: ReadonlySet<string> = new Set([
	"pipe",
	"background",
	"redirect",
	"nested-command",
	"dynamic-argument",
	"unrecognized",
]);

const LIMITS = { statements: 256, commands: 512, argv: 1024, text: 64 * 1024 } as const;

/**
 * Programs that run other code or other programs. A matching allow rule never
 * auto-approves them: what they execute is not visible in the parse.
 */
const INTERPRETER_PATTERN =
	/^(?:ba|z|da|k|c|tc|fi)?sh$|^xonsh$|^python(?:\d+(?:\.\d+)?)?$|^(?:perl|ruby|node|deno|bun|php|lua|tclsh|osascript|env|sudo|su|doas|xargs|nohup|nice|timeout|time|exec|open|launchctl|caffeinate|script)$/;

/** Flags that make an otherwise observational program execute or delete. */
const EXECUTING_FLAGS: Readonly<Record<string, readonly string[]>> = {
	find: ["-exec", "-execdir", "-ok", "-okdir", "-delete"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, what: string): string {
	if (typeof value !== "string") throw new TypeError(`${what} must be a string`);
	if (value.length > LIMITS.text) throw new TypeError(`${what} exceeds ${LIMITS.text} characters`);
	return value;
}

function boundedArray(value: unknown, what: string, max: number): readonly unknown[] {
	if (!Array.isArray(value)) throw new TypeError(`${what} must be an array`);
	if (value.length > max) throw new TypeError(`${what} exceeds ${max} entries`);
	return value;
}

function parseArgument(value: unknown): ShellArgument {
	if (!isRecord(value)) throw new TypeError("argument must be an object");
	const keys = Object.keys(value);
	if (keys.length !== 1) throw new TypeError("argument must have exactly one key");
	if ("literal" in value) return { kind: "literal", value: boundedString(value.literal, "literal argument") };
	if ("dynamic" in value) return { kind: "dynamic", source: boundedString(value.dynamic, "dynamic argument") };
	if ("redirect" in value) return { kind: "redirect", source: boundedString(value.redirect, "redirect") };
	throw new TypeError(`unknown argument kind ${JSON.stringify(keys[0])}`);
}

function parseStatement(value: unknown): ShellStatement {
	if (!isRecord(value)) throw new TypeError("statement must be an object");
	if (value.kind === "python") {
		return {
			kind: "python",
			node: boundedString(value.node, "python node"),
			source: boundedString(value.source, "python source"),
		};
	}
	if (value.kind !== "commands") throw new TypeError(`unknown statement kind ${JSON.stringify(value.kind)}`);
	const operators = boundedArray(value.operators, "operators", LIMITS.commands).map((operator) => {
		if (operator !== "and" && operator !== "or") throw new TypeError("operator must be and or or");
		return operator;
	});
	const commands = boundedArray(value.commands, "commands", LIMITS.commands).map((command) => {
		if (!isRecord(command)) throw new TypeError("command must be an object");
		return { argv: boundedArray(command.argv, "argv", LIMITS.argv).map(parseArgument) };
	});
	const features = boundedArray(value.features, "features", FEATURES.size).map((feature) => {
		if (typeof feature !== "string" || !FEATURES.has(feature)) {
			throw new TypeError(`unknown feature ${JSON.stringify(feature)}`);
		}
		return feature as ShellFeature;
	});
	return { kind: "commands", operators, commands, features };
}

/**
 * Validates an adapter's analysis report, which arrives as untrusted JSON
 * from a child process. Throws TypeError on anything malformed.
 */
export function parseShellAnalysis(value: unknown, interpreter: string): ShellAnalysis {
	if (!isRecord(value)) throw new TypeError("analysis must be an object");
	if (value.ok === false) return { ok: false, error: boundedString(value.error, "analysis error") };
	if (value.ok !== true) throw new TypeError("analysis ok must be a boolean");
	const statements = boundedArray(value.statements, "statements", LIMITS.statements).map(parseStatement);
	if (statements.length === 0) throw new TypeError("analysis has no statements");
	return { ok: true, interpreter, version: boundedString(value.version, "version"), statements };
}

function basename(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash === -1 ? path : path.slice(slash + 1);
}

/** The literal arguments before the first non-literal one. */
function literalPrefix(command: ShellCommand): string[] {
	const prefix: string[] = [];
	for (const arg of command.argv) {
		if (arg.kind !== "literal") break;
		prefix.push(arg.value);
	}
	return prefix;
}

function isFullyLiteral(command: ShellCommand): boolean {
	return command.argv.every((arg) => arg.kind === "literal");
}

/**
 * Argv-prefix matching. `rg *` matches `rg` followed by anything; a pattern
 * without a trailing ` *` matches exactly; a bare `*` matches any command.
 * `byBasename` lets `/bin/rm` match a rule written for `rm`: used for deny and
 * ask rules (broader is safer) but never for allow rules, so a binary planted
 * under a familiar name cannot inherit an approval.
 */
function argvMatches(rule: PermissionRule, argv: readonly string[], byBasename: boolean): boolean {
	if (rule.pattern === "*") return argv.length > 0;
	const tokens = rule.pattern.trim().split(/\s+/);
	const wildcard = tokens[tokens.length - 1] === "*";
	const fixed = wildcard ? tokens.slice(0, -1) : tokens;
	if (fixed.length === 0) return argv.length > 0;
	if (wildcard ? argv.length < fixed.length : argv.length !== fixed.length) return false;
	return fixed.every((token, index) => {
		const value = argv[index]!;
		if (index === 0 && byBasename && !token.includes("/")) return basename(value) === token;
		return value === token;
	});
}

function rulesFor(policy: PermissionPolicy, tool: string, effect: PermissionRule["effect"]): PermissionRule[] {
	return policy.rules.filter((rule) => rule.effect === effect && (rule.tool === tool || rule.tool === "*"));
}

function display(command: ShellCommand): string {
	return command.argv
		.map((arg) => (arg.kind === "literal" ? arg.value : arg.kind === "redirect" ? arg.source : `@(${arg.source})`))
		.join(" ");
}

/**
 * Decides a parsed shell command: deny -> structural ask -> ask rules -> allow
 * rules -> default ask. Unparseable input is denied. Deny rules are checked
 * against every command's literal prefix, so a denial cannot be dodged by
 * appending dynamic arguments; allow rules only cover fully literal commands.
 */
export function evaluateShellAnalysis(policy: PermissionPolicy, tool: string, analysis: ShellAnalysis): ShellDecision {
	if (!analysis.ok) {
		return {
			// The decision reason already carries the parse error; no separate reasons.
			decision: { effect: "deny", reason: `refused: ${analysis.error}`, via: "default" },
			reasons: [],
		};
	}

	const commands = analysis.statements.flatMap((statement) =>
		statement.kind === "commands" ? statement.commands : [],
	);

	for (const command of commands) {
		const prefix = literalPrefix(command);
		const rule = rulesFor(policy, tool, "deny").find((candidate) => argvMatches(candidate, prefix, true));
		if (rule) {
			return {
				decision: { effect: "deny", reason: `blocked by rule: deny ${rule.tool} ${rule.pattern}`, via: "rule" },
				reasons: [`${display(command)} matches deny ${rule.pattern}`],
			};
		}
	}

	const reasons: string[] = [];
	for (const statement of analysis.statements) {
		if (statement.kind === "python") {
			reasons.push(`Python code (${statement.node}): ${statement.source}`);
			continue;
		}
		for (const feature of statement.features) {
			if (feature !== "pipe") reasons.push(`contains ${feature.replace("-", " ")}`);
		}
	}
	for (const command of commands) {
		const program = command.argv[0];
		if (program?.kind !== "literal") {
			reasons.push("the program name is computed at run time");
			continue;
		}
		const name = basename(program.value);
		if (INTERPRETER_PATTERN.test(name)) reasons.push(`${name} runs other code`);
		const executing = EXECUTING_FLAGS[name]?.find((flag) =>
			command.argv.some((arg) => arg.kind === "literal" && arg.value === flag),
		);
		if (executing) reasons.push(`${name} ${executing} executes or deletes`);
	}
	if (reasons.length > 0) {
		return { decision: { effect: "ask", via: "default" }, reasons: [...new Set(reasons)] };
	}

	const asked = commands.find((command) =>
		rulesFor(policy, tool, "ask").some((rule) => argvMatches(rule, literalPrefix(command), true)),
	);
	if (asked) {
		return { decision: { effect: "ask", via: "rule" }, reasons: [`${display(asked)} matches an ask rule`] };
	}

	const uncovered = commands.filter(
		(command) =>
			!isFullyLiteral(command) ||
			!rulesFor(policy, tool, "allow").some((rule) => argvMatches(rule, literalPrefix(command), false)),
	);
	if (commands.length === 0) {
		return { decision: { effect: "ask", via: "default" }, reasons: ["no command found in the parse"] };
	}
	if (uncovered.length === 0) {
		return { decision: { effect: "allow", via: "rule" }, reasons: [] };
	}
	return {
		decision: { effect: "ask", via: "default" },
		reasons: uncovered.map((command) => `no allow rule covers: ${display(command)}`),
	};
}
