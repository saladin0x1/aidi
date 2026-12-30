import { describe, expect, test } from "vitest";
import {
	addRule,
	EMPTY_POLICY,
	evaluatePermission,
	matchesRule,
	parsePolicy,
	serializePolicy,
	validatePolicy,
	type PermissionPolicy,
	type PermissionRequest,
} from "../src/index.ts";

const bash = (command: string): PermissionRequest => ({ tool: "bash", command });
const edit = (path: string): PermissionRequest => ({ tool: "edit", path });

describe("prototype shell-text command guard", () => {
	test("refuses the exact catastrophic command text before rules", () => {
		expect(evaluatePermission(EMPTY_POLICY, bash("rm -rf /"))).toMatchObject({
			effect: "deny",
			via: "command-guard",
		});
		expect(evaluatePermission(EMPTY_POLICY, bash("rm -rf /etc"))).toMatchObject({
			effect: "deny",
			via: "command-guard",
		});
		expect(evaluatePermission(EMPTY_POLICY, bash("rm -rf ~/notes"))).toMatchObject({
			effect: "deny",
			via: "command-guard",
		});
	});

	test("catches the guarded text inside a compound command or substitution", () => {
		expect(evaluatePermission(EMPTY_POLICY, bash("npm test && rm -rf /"))).toMatchObject({
			effect: "deny",
			via: "command-guard",
		});
		expect(evaluatePermission(EMPTY_POLICY, bash("echo $(rm -rf ~)"))).toMatchObject({
			effect: "deny",
			via: "command-guard",
		});
	});

	test("an allow rule cannot override a command guard", () => {
		const policy: PermissionPolicy = {
			schemaVersion: 1,
			rules: [{ tool: "bash", pattern: "rm -rf *", effect: "allow" }],
		};
		expect(evaluatePermission(policy, bash("rm -rf ~"))).toMatchObject({
			effect: "deny",
			via: "command-guard",
		});
	});

	test("documents that shell-text matching is bypassable and therefore not a hard floor", () => {
		expect(evaluatePermission(EMPTY_POLICY, bash("/bin/rm -r -f ~"))).toMatchObject({
			effect: "ask",
			via: "default",
		});
		expect(evaluatePermission(EMPTY_POLICY, bash("rm  -rf ~"))).toMatchObject({
			effect: "ask",
			via: "default",
		});
	});
});

describe("precedence", () => {
	test("deny beats a broader allow; allow cannot carve an exception", () => {
		const policy: PermissionPolicy = {
			schemaVersion: 1,
			rules: [
				{ tool: "bash", pattern: "aws *", effect: "deny" },
				{ tool: "bash", pattern: "aws s3 ls *", effect: "allow" },
			],
		};
		expect(evaluatePermission(policy, bash("aws s3 ls"))).toMatchObject({ effect: "deny", via: "rule" });
	});

	test("deny and ask match any subcommand; allow never covers a compound", () => {
		const policy: PermissionPolicy = {
			schemaVersion: 1,
			rules: [
				{ tool: "bash", pattern: "git clean *", effect: "deny" },
				{ tool: "bash", pattern: "npm publish *", effect: "ask" },
				{ tool: "bash", pattern: "npm test *", effect: "allow" },
			],
		};
		expect(evaluatePermission(policy, bash("cd /tmp && git clean -f"))).toMatchObject({
			effect: "deny",
			via: "rule",
		});
		expect(evaluatePermission(policy, bash("echo ready && npm publish"))).toMatchObject({
			effect: "ask",
			via: "rule",
		});
		// Allow does not auto-approve compounds: every part would need coverage.
		expect(evaluatePermission(policy, bash("npm test && echo done"))).toMatchObject({
			effect: "ask",
			via: "default",
		});
	});
});

describe("matching", () => {
	test("trailing space-star matches the bare command and longer forms", () => {
		const rule = { tool: "bash", pattern: "npm test *", effect: "allow" as const };
		expect(matchesRule(rule, bash("npm test"))).toBe(true);
		expect(matchesRule(rule, bash("npm test --watch"))).toBe(true);
		expect(matchesRule(rule, bash("npm install"))).toBe(false);
	});

	test("raw trailing star is a raw prefix", () => {
		const rule = { tool: "bash", pattern: "ls*", effect: "allow" as const };
		expect(matchesRule(rule, bash("lsof"))).toBe(true);
	});

	test("path rules prefix-match file tools; bare star matches the tool", () => {
		const rule = { tool: "edit", pattern: "/Users/x/demo/derived*", effect: "allow" as const };
		expect(matchesRule(rule, edit("/Users/x/demo/derived/notes.md"))).toBe(true);
		expect(matchesRule(rule, edit("/Users/x/demo/evidence/disk.img"))).toBe(false);
		expect(matchesRule({ tool: "*", pattern: "*", effect: "allow" }, edit("/anything"))).toBe(true);
	});
});

describe("defaults (fail closed)", () => {
	test("read tools allow; mutating tools ask; nothing else auto-allows", () => {
		expect(evaluatePermission(EMPTY_POLICY, { tool: "read", path: "/tmp/x" })).toMatchObject({
			effect: "allow",
			via: "default",
		});
		expect(evaluatePermission(EMPTY_POLICY, { tool: "score_file", path: "x" })).toMatchObject({ effect: "allow" });
		expect(evaluatePermission(EMPTY_POLICY, { tool: "finding_add" })).toMatchObject({ effect: "allow" });
		expect(evaluatePermission(EMPTY_POLICY, { tool: "report_write" })).toMatchObject({ effect: "allow" });
		expect(evaluatePermission(EMPTY_POLICY, bash("ls"))).toMatchObject({ effect: "ask", via: "default" });
		expect(evaluatePermission(EMPTY_POLICY, edit("/tmp/x"))).toMatchObject({ effect: "ask", via: "default" });
		expect(evaluatePermission(EMPTY_POLICY, { tool: "mcp__x__y" })).toMatchObject({
			effect: "ask",
			via: "default",
		});
	});
});

describe("serialization", () => {
	test("round-trips through JSON", () => {
		const policy = addRule(EMPTY_POLICY, { tool: "bash", pattern: "npm test *", effect: "allow" });
		const revived = parsePolicy(serializePolicy(policy));
		expect(revived.rules).toHaveLength(1);
		expect(revived.rules[0]?.pattern).toBe("npm test *");
		expect(evaluatePermission(revived, bash("npm test"))).toMatchObject({ effect: "allow", via: "rule" });
	});

	test("rejects an unsupported schema version and bad rules", () => {
		expect(() => parsePolicy('{"schemaVersion":2,"rules":[]}')).toThrow(/schema version/);
		expect(() => parsePolicy('{"schemaVersion":1,"rules":[{"tool":"","pattern":"x","effect":"allow"}]}')).toThrow(
			/non-empty/,
		);
		expect(() =>
			validatePolicy({ schemaVersion: 1, rules: [{ tool: "bash", pattern: "x", effect: "maybe" }] }),
		).toThrow(/allow, ask, or deny/);
		expect(() => validatePolicy(null)).toThrow(/object/);
		expect(() => validatePolicy({ schemaVersion: 1, rules: [null] })).toThrow(/Rule 0/);
	});

	test("addRule stamps a creation time", () => {
		const policy = addRule(EMPTY_POLICY, { tool: "edit", pattern: "/tmp/*", effect: "deny" });
		expect(typeof policy.rules[0]?.createdAt).toBe("string");
	});
});
