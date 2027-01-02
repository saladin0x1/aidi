#!/usr/bin/env node
/**
 * aidi — the single composition root.
 *
 * One command: `aidi` starts the agent harness (interactive
 * sessions, /resume, tools), `aidi case …` manages the case workspace of the
 * current folder, and `aidi vm …` talks to the aidi-vmd helper. Everything
 * else is passed through to the engine CLI untouched, so no feature of the
 * harness is duplicated here.
 *
 * Folder scoping matches the engine's sessions: a case is a directory with case.json,
 * and every case command defaults to the current directory.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { type Confidence, type EventId } from "@aidi/core";
import { CaseError, IMAGE_RECIPES_DIR, VMD_HELPER_PATH } from "@aidi/tool-adapters";
import { runInit } from "./commands/init.ts";
import { runIngest } from "./commands/ingest.ts";
import { runList } from "./commands/list.ts";
import { runStatus } from "./commands/status.ts";
import { parseConfidence, runFindingAdd, runFindingReview } from "./commands/finding.ts";
import { runReport } from "./commands/report.ts";
import { runVmCapabilities } from "./commands/vm.ts";
import { runVmBootCheck } from "./commands/vm-boot-check.ts";
import { runVmImage } from "./commands/vm-image.ts";
import { runVmSsh } from "./commands/vm-ssh.ts";
import { runVmWindow } from "./commands/vm-window.ts";
import { CliError } from "./cli-error.ts";
import { DEFAULT_TOOLS, engineArgs } from "./engine-args.ts";
import { resolveCaseDir } from "./layout.ts";
import { CLI_VERSION } from "./version.ts";

/** Path of the engine CLI bundle, resolved from this package's build output. */
const ENGINE_CLI = "../../../engine/aidi/packages/forensic-agent/dist/bundle/cli.js";

function fromBuildOutput(relative: string): string {
	const here = dirname(fileURLToPath(import.meta.url));
	return resolve(here, relative);
}

/**
 * Starts the agent harness with Aïdi's hardened composition (see
 * engine-args.ts) and mirrors its exit code. Fails closed: an agent session
 * never starts without the permission gate, which is part of the engine.
 */
function delegateToEngine(args: readonly string[]): void {
	const engine = fromBuildOutput(ENGINE_CLI);
	if (!existsSync(engine)) {
		throw new CliError(`agent harness not built: ${engine}`);
	}
	const result = spawnSync(process.execPath, [engine, ...engineArgs(args)], {
		stdio: "inherit",
	});
	if (result.error) {
		throw new CliError(`failed to start the agent harness: ${result.error.message}`);
	}
	// A signal death (Ctrl+C during the TUI) must not look like a crash.
	process.exitCode = result.status ?? (result.signal ? 130 : 1);
}

interface ParsedTokens {
	flags: Map<string, string[]>;
	positionals: string[];
}

function parseTokens(tokens: readonly string[]): ParsedTokens {
	const flags = new Map<string, string[]>();
	const positionals: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]!;
		if (token === "--") {
			positionals.push(...tokens.slice(i + 1));
			break;
		}
		if (!token.startsWith("--")) {
			positionals.push(token);
			continue;
		}
		const equals = token.indexOf("=");
		const name = (equals === -1 ? token : token.slice(0, equals)).slice(2);
		if (name.length === 0) throw new CliError("empty flag name");
		const inlineValue = equals === -1 ? undefined : token.slice(equals + 1);
		const value = inlineValue ?? tokens[++i];
		if (value === undefined) throw new CliError(`flag --${name} needs a value`);
		const existing = flags.get(name) ?? [];
		existing.push(value);
		flags.set(name, existing);
	}
	return { flags, positionals };
}

function requireFlag(flags: Map<string, string[]>, name: string): string {
	const value = flags.get(name)?.[0];
	if (value === undefined) throw new CliError(`missing required flag --${name}`);
	return value;
}

function singleFlag(flags: Map<string, string[]>, name: string): string | undefined {
	const values = flags.get(name);
	if (values && values.length > 1) throw new CliError(`flag --${name} may appear only once`);
	return values?.[0];
}

/** The case directory: --case <dir> when given, otherwise the current directory. */
function caseDirFrom(flags: Map<string, string[]>): string {
	const given = singleFlag(flags, "case");
	return resolveCaseDir(given ?? ".");
}

const CASE_USAGE = `aidi case ${CLI_VERSION} — case workspace commands

You do not need these to start: run 'aidi' in a folder and accept it as a case.

Usage (in the folder of a case, or with --case <dir>):
  aidi case init [dir] [--name <name>] [--description <text>]
                make a folder a case without the question, for scripts
  aidi case ingest <file>... [--case <dir>]
  aidi case list [--case <dir>]
  aidi case status [--case <dir>]
  aidi case finding add --claim <text> [--confidence low|medium|high]
                [--question <Q1024>] [--supports <eventIds,comma-separated>]
                [--limitation <text>]... [--case <dir>]
  aidi case finding review <findingId> --state confirmed|disproved [--case <dir>]
  aidi case report [--case <dir>]
  aidi case help

Records are kept in ~/.aidi/cases/, never in the folder. A folder that holds
its own case.json, from an earlier version, still works.

'aidi vm …' talks to the VM helper (see 'aidi vm help'). Everything else
you type after 'aidi' goes to the agent harness
('aidi', 'aidi --help', 'aidi -r', ...). Sessions belong to folders, and
/resume lists this folder's sessions. Every session starts hardened:
permission gate loaded, default tools (${DEFAULT_TOOLS}: read-only built-ins
and the sandboxed xonsh shell) unless you pass --tools, offline startup, and no project context files, extension discovery,
or MCP servers.`;

async function runCaseCommand(rest: readonly string[]): Promise<void> {
	const subcommand = rest[0];
	const tokens = rest.slice(1);
	if (subcommand === undefined || subcommand === "help" || subcommand === "--help") {
		console.log(CASE_USAGE);
		return;
	}
	const parsed = parseTokens(tokens);

	switch (subcommand) {
		case "init": {
			const target = parsed.positionals[0] ?? ".";
			if (target.startsWith("-")) {
				throw new CliError("init target must be a directory path, not a flag");
			}
			runInit({
				folder: target,
				name: singleFlag(parsed.flags, "name"),
				description: singleFlag(parsed.flags, "description"),
			});
			return;
		}
		case "ingest": {
			const files = parsed.positionals;
			if (files.length === 0) {
				throw new CliError("ingest needs at least one file path");
			}
			await runIngest({ caseDir: caseDirFrom(parsed.flags), files });
			return;
		}
		case "list": {
			runList({ caseDir: caseDirFrom(parsed.flags) });
			return;
		}
		case "status": {
			runStatus({ caseDir: caseDirFrom(parsed.flags) });
			return;
		}
		case "finding": {
			const caseDir = caseDirFrom(parsed.flags);
			const action = parsed.positionals[0];
			if (action === "add") {
				const confidence = singleFlag(parsed.flags, "confidence") ?? "medium";
				const supports = (singleFlag(parsed.flags, "supports") ?? "")
					.split(",")
					.map((id) => id.trim())
					.filter((id) => id.length > 0);
				await runFindingAdd({
					caseDir,
					claim: requireFlag(parsed.flags, "claim"),
					confidence: parseConfidence(confidence) as Confidence,
					questionId: singleFlag(parsed.flags, "question"),
					supports: supports as EventId[],
					limitations: parsed.flags.get("limitation") ?? [],
				});
				return;
			}
			if (action === "review") {
				const findingId = parsed.positionals[1];
				if (findingId === undefined) {
					throw new CliError("finding review needs a finding id");
				}
				const state = singleFlag(parsed.flags, "state");
				if (state !== "confirmed" && state !== "disproved") {
					throw new CliError("--state must be confirmed or disproved");
				}
				await runFindingReview({ caseDir, findingId, state });
				return;
			}
			throw new CliError("finding needs an action: add or review");
		}
		case "report": {
			runReport({ caseDir: caseDirFrom(parsed.flags) });
			return;
		}
		default:
			throw new CliError(`unknown case command: ${subcommand} (try: aidi case help)`);
	}
}

const VM_USAGE = `aidi vm ${CLI_VERSION} — VM helper commands (aidi-vmd, ADR 0006)

Usage:
  aidi vm capabilities [--json]   what this Mac and the helper build can do
  aidi vm image bake <recipe>     golden image from a recipe in images/, reused once baked
       --allow-network            permit downloading the source named in the recipe
       --from <path>              use a local copy of that source instead
  aidi vm image list              golden images in ~/.aidi/images
  aidi vm boot-check <recipe>     boot a disposable guest, wait for its login prompt, destroy it
       --count <n>                repeat 1 to 20 times
  aidi vm window <recipe>         boot a disposable guest and show its screen in a watch-only window
  aidi vm ssh [vm]                open a shell in a running guest, no password; its window shows the same
  aidi vm help

The helper is built and ad-hoc signed on this Mac by scripts/build-vmd.zsh.
Guests have no network and are not ready for malware.`;

async function runVmCommand(rest: readonly string[]): Promise<void> {
	const subcommand = rest[0];
	if (subcommand === undefined || subcommand === "help" || subcommand === "--help") {
		console.log(VM_USAGE);
		return;
	}
	switch (subcommand) {
		case "capabilities": {
			const extra = rest.slice(1).filter((token) => token !== "--json");
			if (extra.length > 0) throw new CliError(`unexpected argument: ${extra[0]} (try: aidi vm help)`);
			console.log(await runVmCapabilities(VMD_HELPER_PATH, { json: rest.includes("--json") }));
			return;
		}
		case "image": {
			const dirs = { recipesDir: IMAGE_RECIPES_DIR, homeDir: join(homedir(), ".aidi"), helperPath: VMD_HELPER_PATH };
			console.log(await runVmImage(rest.slice(1), dirs, (step) => console.error(`${step} ...`)));
			return;
		}
		case "boot-check": {
			await runVmBootCheck(rest.slice(1), VMD_HELPER_PATH, console.log);
			return;
		}
		case "window": {
			await runVmWindow(rest.slice(1), VMD_HELPER_PATH, console.log);
			return;
		}
		case "ssh": {
			process.exitCode = await runVmSsh(rest.slice(1), join(homedir(), ".aidi"), console.error);
			return;
		}
		default:
			throw new CliError(`unknown vm command: ${subcommand} (try: aidi vm help)`);
	}
}

async function main(): Promise<void> {
	const argv = process.argv.slice(2);
	if (argv[0] === "case") {
		await runCaseCommand(argv.slice(1));
		return;
	}
	if (argv[0] === "vm") {
		await runVmCommand(argv.slice(1));
		return;
	}
	// `aidi help`, `--help`, and `-h` show every surface, then the harness help.
	if (argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") {
		console.log(CASE_USAGE);
		console.log(`\n${VM_USAGE}`);
		console.log("\n--- agent harness ---\n");
		delegateToEngine(["--help"]);
		return;
	}
	delegateToEngine(argv);
}

main().catch((error: unknown) => {
	if (error instanceof CliError || error instanceof CaseError) {
		console.error(`error: ${error.message}`);
	} else {
		console.error(error);
	}
	process.exitCode = 1;
});
