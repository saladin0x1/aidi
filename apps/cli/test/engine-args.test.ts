import { describe, expect, test } from "vitest";
import { DEFAULT_TOOLS, engineArgs, isSessionlessSubcommand } from "../src/engine-args.ts";

const launch = (args: readonly string[]) => engineArgs(args);

const HARDENED = [
	"--no-context-files",
	"--no-extensions",
	"--no-mcp",
	"--offline",
	"--permission-gate",
];

describe("engineArgs: hardened harness composition", () => {
	test("a plain session gets the gate, the default loadout, and every isolation flag", () => {
		expect(launch([])).toEqual([...HARDENED, "--tools", DEFAULT_TOOLS]);
		expect(DEFAULT_TOOLS).toBe("read,grep,find,ls,xonsh,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel,plan_panel");
	});

	test("hardening is prepended, so user arguments, `--`, and dangling flags cannot swallow it", () => {
		expect(launch(["-r"])).toEqual([...HARDENED, "--tools", DEFAULT_TOOLS, "-r"]);
		expect(launch(["--model", "x", "--", "--context-files"])).toEqual([
			...HARDENED,
			"--tools",
			DEFAULT_TOOLS,
			"--model",
			"x",
			"--",
			"--context-files",
		]);
	});

	test("an explicit tool choice replaces the default loadout, but never removes the gate", () => {
		// The engine keeps only the last --tools value, so Aïdi must not add its own.
		expect(launch(["--tools", "read,bash"])).toEqual([...HARDENED, "--tools", "read,bash"]);
		expect(launch(["-t", "read"])).toEqual([...HARDENED, "-t", "read"]);
		expect(launch(["--no-tools"])).toEqual([...HARDENED, "--no-tools"]);
		expect(launch(["-nt"])).toEqual([...HARDENED, "-nt"]);
	});

	test("+name / -name tool entries adjust Aïdi's default loadout, not the engine's", () => {
		// Unresolved, the engine would apply these to read,bash,edit,write.
		expect(launch(["--tools", "-xonsh"])).toEqual([...HARDENED, "--tools", "read,grep,find,ls,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel,plan_panel"]);
		expect(launch(["-t", "-grep"])).toEqual([...HARDENED, "-t", "read,find,ls,xonsh,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel,plan_panel"]);
		expect(launch(["--tools", "+xonsh"])).toEqual([...HARDENED, "--tools", DEFAULT_TOOLS]);
		expect(launch(["--tools", "+bash"])).toEqual([...HARDENED, "--tools", "read,grep,find,ls,xonsh,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel,plan_panel,bash"]);
		expect(launch(["--tools", "-read,-grep,-find,-ls,-xonsh,-score_file,-ida_open,-ida_python,-ida_reference,-ida_close,-finding_add,-report_write,-task_list,-task_output,-task_stop,-vm_list,-vm_start,-vm_log,-vm_stop,-vm_panel,-plan_panel"])).toEqual([...HARDENED, "--tools", ""]);
		expect(launch(["--tools", "-xonsh", "--tools", "-ls"])).toEqual([
			...HARDENED,
			"--tools",
			"read,grep,find,ls,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel,plan_panel",
			"--tools",
			"read,grep,find,xonsh,score_file,ida_open,ida_python,ida_reference,ida_close,finding_add,report_write,task_list,task_output,task_stop,vm_list,vm_start,vm_log,vm_stop,vm_panel,plan_panel",
		]);
	});

	test("mixed or pattern tool values are left for the engine to reject", () => {
		expect(launch(["--tools", "read,+bash"])).toEqual([...HARDENED, "--tools", "read,+bash"]);
		expect(launch(["--tools", "+*"])).toEqual([...HARDENED, "--tools", "+*"]);
	});

	test("only the value of a tools flag is rewritten", () => {
		expect(launch(["+xonsh"])).toEqual([...HARDENED, "--tools", DEFAULT_TOOLS, "+xonsh"]);
	});

	test("a user extension loads alongside the gate, not instead of it", () => {
		expect(launch(["-e", "./mine.ts"])).toEqual([...HARDENED, "--tools", DEFAULT_TOOLS, "-e", "./mine.ts"]);
	});

	test("sessionless subcommands the engine matches by position pass through unchanged", () => {
		expect(launch(["mcp", "list"])).toEqual(["mcp", "list"]);
		expect(launch(["config"])).toEqual(["config"]);
		expect(launch(["auth", "login", "anthropic"])).toEqual(["auth", "login", "anthropic"]);
		expect(launch(["auth", "logout"])).toEqual(["auth", "logout"]);
		expect(isSessionlessSubcommand(["auth", "login"])).toBe(true);
		expect(isSessionlessSubcommand(["config"])).toBe(true);
	});

	test("words that only resemble subcommands still start a hardened session", () => {
		// `aidi auth` alone is a chat message to the engine, so it must be hardened.
		expect(launch(["auth"])).toEqual([...HARDENED, "--tools", DEFAULT_TOOLS, "auth"]);
		expect(launch(["auth", "status"])[0]).toBe("--no-context-files");
		expect(isSessionlessSubcommand(["read the mcp notes"])).toBe(false);
	});

	test("does not mutate the caller's argument array", () => {
		const args = ["-r"];
		launch(args);
		expect(args).toEqual(["-r"]);
	});
});
