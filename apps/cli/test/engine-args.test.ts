import { describe, expect, test } from "vitest";
import { engineArgs } from "../src/engine-args.ts";

describe("engineArgs: hardened agent-harness launch", () => {
	test("every session launch disables project context files, before user arguments", () => {
		expect(engineArgs([])).toEqual(["--no-context-files"]);
		expect(engineArgs(["-r"])).toEqual(["--no-context-files", "-r"]);
		expect(engineArgs(["--help"])).toEqual(["--no-context-files", "--help"]);
		// Prepending keeps the flag out of reach of a user `--` or a dangling value flag.
		expect(engineArgs(["--model", "x", "--", "--context-files"])).toEqual([
			"--no-context-files",
			"--model",
			"x",
			"--",
			"--context-files",
		]);
	});

	test("sessionless subcommands the engine matches by position pass through unchanged", () => {
		expect(engineArgs(["mcp", "list"])).toEqual(["mcp", "list"]);
		expect(engineArgs(["auth", "login", "anthropic"])).toEqual(["auth", "login", "anthropic"]);
		expect(engineArgs(["auth", "logout"])).toEqual(["auth", "logout"]);
	});

	test("words that only resemble subcommands still start a hardened session", () => {
		// `aidi auth` alone is a chat message to the engine, so it must be hardened.
		expect(engineArgs(["auth"])).toEqual(["--no-context-files", "auth"]);
		expect(engineArgs(["auth", "status"])).toEqual(["--no-context-files", "auth", "status"]);
		expect(engineArgs(["read the mcp notes"])).toEqual(["--no-context-files", "read the mcp notes"]);
	});

	test("does not mutate the caller's argument array", () => {
		const args = ["-r"];
		engineArgs(args);
		expect(args).toEqual(["-r"]);
	});
});
