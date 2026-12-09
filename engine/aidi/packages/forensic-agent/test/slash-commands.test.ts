import { describe, expect, test } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";

describe("built-in slash command surface", () => {
	const commandNames = BUILTIN_SLASH_COMMANDS.map((command) => command.name);

	test("retains sharing and API-key management commands", () => {
		expect(commandNames).toEqual(expect.arrayContaining(["share", "login", "logout"]));
	});

	test("omits archived bug-report and changelog commands", () => {
		expect(commandNames).not.toContain("bug");
		expect(commandNames).not.toContain("changelog");
	});
});
