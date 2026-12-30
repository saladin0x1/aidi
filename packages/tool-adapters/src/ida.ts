/**
 * Runs Hex-Rays' official IDA MCP server in a sandbox for one case (ADR 0015).
 *
 * The server lets a model run any Python inside IDA, so the server and IDA run
 * under the same Seatbelt profile as a xonsh command (S1 to S16 in xonsh.ts),
 * with one exception: the two talk over this Mac's loopback network. They write
 * only in the case's `working/`, and get a copy of a file, never the original.
 *
 * This module starts processes and prepares files. The MCP protocol itself is
 * the engine's business.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	constants,
	copyFileSync,
	createReadStream,
	existsSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { systemTimestamp, type ToolRunId, type ToolRunStatus } from "@aidi/core";
import { updateCase } from "./case-workspace.ts";
import { RunWatcher } from "./run-watcher.ts";
import { prepareSandbox, seatbeltArguments } from "./xonsh.ts";

/** The linked official server (a git submodule). It works once its `.venv` exists. */
export const IDA_SERVER_DIR = fileURLToPath(new URL("../../../third_party/ida-mcp", import.meta.url));

/**
 * The one difference from the profile of a shell command. It is loopback only,
 * but it does reach every service that listens on this Mac's loopback address.
 */
const LOOPBACK = [
	'(allow network-bind network-inbound (local ip "localhost:*"))',
	'(allow network-outbound (remote ip "localhost:*"))',
	"",
].join("\n");

/**
 * Added only when the user agreed to the cloud decompiler. macOS cannot limit
 * this to one server, so code that runs in IDA can then reach any HTTPS server.
 */
const HTTPS = [
	'(allow network-outbound (remote tcp "*:443"))',
	'(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
	"",
].join("\n");

export interface IdaSetup {
	readonly serverDir: string;
	/** The IDA application bundle. */
	readonly app: string;
	/** License files IDA may read. */
	readonly licenses: readonly string[];
	/** IDA's own settings, which hold the owner's acceptance of its terms. */
	readonly settings: string;
}

export type IdaDiscovery =
	| { readonly ok: true; readonly setup: IdaSetup }
	| { readonly ok: false; readonly reason: string };

export interface IdaChoices {
	/** A server folder to use instead of the linked one. */
	readonly serverDir?: string | undefined;
	/** The license file the user chose in `/login`. */
	readonly license?: string | undefined;
}

/** Finds IDA, its license, and the server. Starts nothing. */
export function discoverIda(
	{ serverDir = IDA_SERVER_DIR, license }: IdaChoices,
	{ home = homedir(), applications = "/Applications" }: { readonly home?: string; readonly applications?: string } = {},
): IdaDiscovery {
	const app = (existsSync(applications) ? readdirSync(applications) : [])
		.filter((name) => /^IDA .*\.app$/.test(name))
		.map((name) => join(applications, name))
		.filter((path) => existsSync(join(path, "Contents/MacOS/libidalib.dylib")))
		.sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
		.at(-1);
	if (!app) return { ok: false, reason: `no IDA with idalib in ${applications} (it needs IDA 9.4 or newer)` };
	if (!existsSync(join(serverDir, ".venv/bin/ida-mcp"))) {
		return { ok: false, reason: `the IDA server in ${serverDir} is not set up: it has no .venv` };
	}
	const settings = join(home, ".idapro/ida.reg");
	if (!existsSync(settings)) return { ok: false, reason: "open IDA once and accept its terms first" };
	// IDA's settings may name a license in its own folder, whatever was chosen here.
	const own = readdirSync(dirname(settings)).filter((name) => name.endsWith(".hexlic"));
	const licenses = [...(license ? [license] : []), ...own.map((name) => join(dirname(settings), name))].filter(existsSync);
	if (licenses.length === 0) return { ok: false, reason: "no IDA license was chosen; the user can run /login ida" };
	return { ok: true, setup: { serverDir, app, licenses, settings } };
}

/** The running server, in the shape the engine's MCP transport expects. */
export interface IdaProcess {
	write(data: Uint8Array | string): void;
	closeStdin(): void;
	/** Kills the server, IDA, and whatever they started. */
	close(): void;
	readonly exited: Promise<void>;
}

export interface IdaOutput {
	onStdout(bytes: Uint8Array): void;
	onStderr(bytes: Uint8Array): void;
}

/** Starts the server for a case. Rejects when macOS does not confirm the sandbox. */
export async function startIda(
	{ serverDir, app, licenses, settings }: IdaSetup,
	{ caseDir, online }: { readonly caseDir: string; readonly online: boolean },
	output: IdaOutput,
): Promise<IdaProcess> {
	const sandbox = prepareSandbox(caseDir, licenses, "working");
	const own = join(sandbox.workDir, ".ida");
	for (const name of ["user", "nexus", "mcp"]) mkdirSync(join(own, name), { recursive: true });
	copyFileSync(settings, join(own, "user", "ida.reg"));
	// A link, because a copy would leave the owner's name and email in the case.
	const link = join(own, "user", "aidi.hexlic");
	rmSync(link, { force: true });
	symlinkSync(realpathSync(licenses[0]!), link);

	const python = join(serverDir, ".venv/bin/python");
	const roots = [serverDir, join(realpathSync(python), "../.."), app].map((root) => realpathSync(root));
	const home = realpathSync(homedir());
	const broad = roots.find((root) => home === root || home.startsWith(root === "/" ? root : `${root}/`));
	if (broad) throw new Error(`refusing to show ${broad} to IDA`);

	const watcher = new RunWatcher(python);
	const sandboxed = seatbeltArguments({ python, version: "", toolRoots: roots }, sandbox, watcher.tag);
	sandboxed[1] += online ? LOOPBACK + HTTPS : LOOPBACK;
	const child = spawn(
		"/usr/bin/sandbox-exec",
		[...sandboxed, python, "-B", join(serverDir, ".venv/bin/ida-mcp"), "stdio", "--agent=aidi"],
		{
			cwd: sandbox.workDir,
			detached: true,
			stdio: ["pipe", "pipe", "pipe"],
			// No key and nothing else of the user's environment.
			env: {
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
				HOME: sandbox.workDir,
				TMPDIR: `${join(sandbox.workDir, ".tmp")}/`,
				LANG: "en_US.UTF-8",
				PYTHONDONTWRITEBYTECODE: "1",
				IDADIR: join(app, "Contents/MacOS"),
				IDAUSR: join(own, "user"),
				IDA_NEXUS_STATE_DIR: join(own, "nexus"),
				IDA_MCP_STATE_DIR: join(own, "mcp"),
				// Workers stay inside this sandbox, and the user's open IDA windows stay out of reach.
				IDA_NEXUS_IDALIB_ONLY: "1",
			},
		},
	);
	child.stdin.on("error", () => {});
	child.stdout.on("data", (bytes: Buffer) => output.onStdout(bytes));
	child.stderr.on("data", (bytes: Buffer) => output.onStderr(bytes));
	const exited = new Promise<void>((resolve) => {
		child.on("error", () => resolve());
		child.on("exit", () => void watcher.stopAll().then(() => resolve()));
	});
	const close = () => {
		void watcher.stopAll();
		try {
			if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	};
	if (child.pid === undefined || !(await watcher.tracks(child.pid))) {
		close();
		throw new Error("macOS did not confirm the sandbox, so IDA was not used");
	}
	return { write: (data) => void child.stdin.write(data), closeStdin: () => child.stdin.end(), close, exited };
}

async function sha256Of(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
	return hash.digest("hex");
}

/** Gives IDA a copy of a frozen file: IDA writes its database next to the file it opens. */
export async function copyForIda(caseDir: string, frozen: string, name: string): Promise<{ readonly path: string; readonly sha256: string }> {
	const sha256 = await sha256Of(frozen);
	const folder = join(realpathSync(caseDir), "working", "ida", sha256.slice(0, 16));
	const path = join(folder, basename(name));
	if (existsSync(path) && (await sha256Of(path)) === sha256) return { path, sha256 };
	// A changed copy also means a database that describes something else.
	rmSync(folder, { recursive: true, force: true });
	mkdirSync(folder, { recursive: true });
	copyFileSync(frozen, path, constants.COPYFILE_FICLONE);
	chmodSync(path, 0o600);
	return { path, sha256 };
}

/** Records what was done with IDA as a tool run of the case. */
export async function recordIdaRun(
	caseDir: string,
	run: { readonly action: string; readonly args: Readonly<Record<string, unknown>>; readonly app: string; readonly startedAt: number; readonly status: ToolRunStatus; readonly error?: string },
): Promise<ToolRunId> {
	return updateCase(
		caseDir,
		(store) =>
			store.recordToolRun({
				tool: { name: run.action, version: basename(run.app, ".app"), adapter: "ida-mcp" },
				args: run.args,
				status: run.status,
				startedAt: systemTimestamp(run.startedAt),
				endedAt: systemTimestamp(Date.now()),
				...(run.error ? { error: run.error.slice(0, 500) } : {}),
			}).id,
	);
}
