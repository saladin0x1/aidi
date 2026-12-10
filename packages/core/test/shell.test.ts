import { describe, expect, test } from "vitest";
import { EMPTY_POLICY, evaluateShellAnalysis, parseShellAnalysis, type PermissionPolicy } from "../src/index.ts";

/** Builds the runner's wire format for a list of literal commands. */
function wire(...commands: (string | { dynamic: string } | { redirect: string })[][]): unknown {
	return {
		ok: true,
		version: "0.25.0",
		statements: [
			{
				kind: "commands",
				operators: commands.slice(1).map(() => "and"),
				commands: commands.map((argv) => ({
					argv: argv.map((arg) => (typeof arg === "string" ? { literal: arg } : arg)),
				})),
				features: [],
			},
		],
	};
}

const analyze = (value: unknown) => parseShellAnalysis(value, "xonsh");

const policy = (...rules: [string, "allow" | "ask" | "deny"][]): PermissionPolicy => ({
	schemaVersion: 1,
	rules: rules.map(([pattern, effect]) => ({ tool: "xonsh", pattern, effect })),
});

describe("parseShellAnalysis (untrusted runner JSON)", () => {
	test("accepts the runner's wire format", () => {
		const analysis = analyze(wire(["ls", "-la"]));
		expect(analysis.ok).toBe(true);
		if (analysis.ok) expect(analysis.statements[0]).toMatchObject({ kind: "commands" });
	});

	test("rejects malformed or oversized reports", () => {
		expect(() => analyze(null)).toThrow(TypeError);
		expect(() => analyze({ ok: "yes" })).toThrow(/boolean/);
		expect(() => analyze({ ok: true, version: "1", statements: [] })).toThrow(/no statements/);
		expect(() => analyze({ ok: true, version: "1", statements: [{ kind: "shell" }] })).toThrow(/statement kind/);
		const badFeature = wire(["ls"]) as { statements: { features: string[] }[] };
		badFeature.statements[0]!.features = ["teleport"];
		expect(() => analyze(badFeature)).toThrow(/feature/);
		const twoKeys = { ok: true, version: "1", statements: [{ kind: "commands", operators: [], features: [], commands: [{ argv: [{ literal: "a", dynamic: "b" }] }] }] };
		expect(() => analyze(twoKeys)).toThrow(/exactly one key/);
		const huge = wire(Array.from({ length: 2000 }, () => "x"));
		expect(() => analyze(huge)).toThrow(/exceeds/);
	});

	test("carries a parse failure through as a value", () => {
		expect(analyze({ ok: false, error: "does not parse" })).toEqual({ ok: false, error: "does not parse" });
	});
});

describe("evaluateShellAnalysis", () => {
	test("unparseable commands are denied, not asked", () => {
		const result = evaluateShellAnalysis(EMPTY_POLICY, "xonsh", analyze({ ok: false, error: "does not parse as xonsh: code: x" }));
		expect(result.decision).toMatchObject({ effect: "deny", via: "default", reason: "refused: does not parse as xonsh: code: x" });
		expect(result.reasons).toEqual([]);
	});

	test("with no rules every command asks; nothing is allowed by default", () => {
		const result = evaluateShellAnalysis(EMPTY_POLICY, "xonsh", analyze(wire(["ls"])));
		expect(result.decision).toMatchObject({ effect: "ask", via: "default" });
		expect(result.reasons).toEqual(["no allow rule covers: ls"]);
	});

	test("an allow rule covers every command of a compound, including both sides of &&", () => {
		const rules = policy(["ls *", "allow"], ["echo *", "allow"]);
		expect(evaluateShellAnalysis(rules, "xonsh", analyze(wire(["ls"], ["echo", "B"]))).decision).toMatchObject({
			effect: "allow",
		});
		// The second command of `ls && rm -rf x` is visible, so ls's rule cannot carry it.
		const mixed = evaluateShellAnalysis(rules, "xonsh", analyze(wire(["ls"], ["rm", "-rf", "x"])));
		expect(mixed.decision).toMatchObject({ effect: "ask" });
		expect(mixed.reasons).toEqual(["no allow rule covers: rm -rf x"]);
	});

	test("deny wins, matches any command of a compound, and matches by basename", () => {
		const rules = policy(["rm *", "deny"], ["ls *", "allow"]);
		expect(evaluateShellAnalysis(rules, "xonsh", analyze(wire(["ls"], ["rm", "-rf", "x"]))).decision).toMatchObject({
			effect: "deny",
			via: "rule",
		});
		expect(evaluateShellAnalysis(rules, "xonsh", analyze(wire(["/bin/rm", "x"]))).decision).toMatchObject({
			effect: "deny",
		});
		// Appending a dynamic argument cannot dodge a deny on the literal prefix.
		expect(evaluateShellAnalysis(rules, "xonsh", analyze(wire(["rm", { dynamic: "target" }]))).decision).toMatchObject({
			effect: "deny",
		});
	});

	test("allow rules never match by basename, so a planted ./rg cannot inherit rg's approval", () => {
		const rules = policy(["rg *", "allow"]);
		expect(evaluateShellAnalysis(rules, "xonsh", analyze(wire(["rg", "x"]))).decision).toMatchObject({ effect: "allow" });
		expect(evaluateShellAnalysis(rules, "xonsh", analyze(wire(["./rg", "x"]))).decision).toMatchObject({ effect: "ask" });
	});

	test("anything that hides what runs asks, even under a matching allow rule", () => {
		const rules = policy(["echo *", "allow"], ["cat *", "allow"], ["bash *", "allow"], ["find *", "allow"]);
		const cases: [unknown, RegExp][] = [
			[{ ...(wire(["echo", { dynamic: "subproc_captured_stdout(...)" }]) as object), statements: [{ kind: "commands", operators: [], features: ["nested-command"], commands: [{ argv: [{ literal: "echo" }, { dynamic: "$(rm -rf x)" }] }] }] }, /nested command/],
			[{ ok: true, version: "1", statements: [{ kind: "commands", operators: [], features: ["redirect"], commands: [{ argv: [{ literal: "cat" }, { literal: "a" }, { redirect: "('>', 'b')" }] }] }] }, /redirect/],
			[{ ok: true, version: "1", statements: [{ kind: "python", node: "Import", source: "import os" }] }, /Python code/],
			[wire(["bash", "-c", "rm -rf x"]), /bash runs other code/],
			[wire(["/usr/bin/python3", "x.py"]), /python3 runs other code/],
			[wire(["find", ".", "-delete"]), /find -delete/],
			[wire([{ dynamic: "prog" }, "x"]), /computed at run time/],
		];
		for (const [value, reason] of cases) {
			const result = evaluateShellAnalysis(rules, "xonsh", analyze(value));
			expect(result.decision).toMatchObject({ effect: "ask", via: "default" });
			expect(result.reasons.join("\n")).toMatch(reason);
		}
	});

	test("a pipe of allowed commands is allowed; an ask rule forces a fresh checkpoint", () => {
		const piped = { ok: true, version: "1", statements: [{ kind: "commands", operators: [], features: ["pipe"], commands: [{ argv: [{ literal: "echo" }, { literal: "A" }] }, { argv: [{ literal: "wc" }, { literal: "-c" }] }] }] };
		expect(
			evaluateShellAnalysis(policy(["echo *", "allow"], ["wc *", "allow"]), "xonsh", analyze(piped)).decision,
		).toMatchObject({ effect: "allow" });
		expect(
			evaluateShellAnalysis(policy(["shasum *", "ask"], ["shasum *", "allow"]), "xonsh", analyze(wire(["shasum", "f"]))).decision,
		).toMatchObject({ effect: "ask", via: "rule" });
	});

	test("rules for other tools do not apply; '*' tool rules do", () => {
		const other: PermissionPolicy = { schemaVersion: 1, rules: [{ tool: "bash", pattern: "ls *", effect: "allow" }] };
		expect(evaluateShellAnalysis(other, "xonsh", analyze(wire(["ls"]))).decision).toMatchObject({ effect: "ask" });
		const any: PermissionPolicy = { schemaVersion: 1, rules: [{ tool: "*", pattern: "rm *", effect: "deny" }] };
		expect(evaluateShellAnalysis(any, "xonsh", analyze(wire(["rm", "x"]))).decision).toMatchObject({ effect: "deny" });
	});
});
