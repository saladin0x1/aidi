/**
 * Draws a report with Typst (ADR 0018).
 *
 * Typst is one program that turns a template and data into a PDF. The data
 * holds text from hostile files, so Typst runs in a Seatbelt sandbox: no
 * network, no other program, and nothing to read but its own file, the fonts,
 * and the folder of the report, which is also the only place it can write.
 */
import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const TIMEOUT_MS = 60_000;
/** Older versions lay a page out differently, or lack an option used here. */
const OLDEST = [0, 13] as const;

export interface TypstInstallation {
	readonly path: string;
	readonly version: string;
}

export type TypstDiscovery =
	| { readonly ok: true; readonly installation: TypstInstallation }
	| { readonly ok: false; readonly reason: string };

export interface TypstJob {
	/** Holds the template and its data. The PDF is written here. */
	readonly folder: string;
	readonly template: string;
	readonly output: string;
	readonly fontsDir: string;
	readonly inputs: Readonly<Record<string, string>>;
	/** Written into the PDF, in milliseconds, so that drawing it again gives the same file. */
	readonly writtenAt: number;
	readonly signal?: AbortSignal | undefined;
	readonly timeoutMs?: number;
}

const INSTALL = "install it with: brew install typst";

/** Finds Typst on the search path or where Homebrew puts it. */
export function discoverTypst(searchPath: string = process.env.PATH ?? ""): TypstDiscovery {
	const folders = [...searchPath.split(":").filter((folder) => folder.startsWith("/")), "/opt/homebrew/bin", "/usr/local/bin"];
	for (const folder of folders) {
		const path = join(folder, "typst");
		try {
			accessSync(path, constants.X_OK);
			if (!statSync(path).isFile()) continue;
			const answer = execFileSync(path, ["--version"], { encoding: "utf8", timeout: 10_000, env: {} });
			const version = /^typst (\d+)\.(\d+)\.(\d+)/.exec(answer);
			if (!version) return { ok: false, reason: `${path} does not say which version it is` };
			const [major, minor] = [Number(version[1]), Number(version[2])];
			if (major === OLDEST[0] && minor < OLDEST[1]) {
				return { ok: false, reason: `Typst ${OLDEST.join(".")} or newer is needed, and ${path} is ${version[0].slice(6)}` };
			}
			return { ok: true, installation: { path: realpathSync(path), version: version[0].slice(6) } };
		} catch {
			// Not in this folder, or not a program that starts.
		}
	}
	return { ok: false, reason: `Typst is not installed; ${INSTALL}` };
}

/** The sandbox of Typst. Paths are parameters, never part of the profile. */
export function typstProfile(): string {
	return [
		"(version 1)",
		// What is not listed is refused: the network, new processes, other services, other files.
		"(deny default)",
		// `(deny default)` does not cover these three (see S4 to S6 in xonsh.ts).
		"(deny process-info*)",
		"(deny ipc-sysv*)",
		"(deny iokit-get-properties)",
		'(allow process-exec (literal (param "TYPST")))',
		'(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "kern.os") (sysctl-name "kern.version"))',
		"(allow file-read-metadata)",
		'(allow file-read* (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share") (literal "/dev/urandom")',
		'  (literal (param "TYPST")) (subpath (param "FONTS")) (subpath (param "FOLDER")))',
		'(allow file-write* (subpath (param "FOLDER")))',
		"",
	].join("\n");
}

/** Draws one PDF. Throws with Typst's own message when it cannot. */
export async function drawPdf({ path }: TypstInstallation, job: TypstJob): Promise<void> {
	const folder = realpathSync(job.folder);
	for (const name of [job.template, job.output]) {
		if (basename(name) !== name || name.startsWith(".")) throw new Error(`${name} must be a plain file name`);
	}
	const parameters = [`TYPST=${path}`, `FONTS=${realpathSync(job.fontsDir)}`, `FOLDER=${folder}`].flatMap((each) => ["-D", each]);
	const inputs = Object.entries(job.inputs).flatMap(([name, value]) => ["--input", `${name}=${value}`]);
	const child = spawn(
		SANDBOX_EXEC,
		[
			"-p",
			typstProfile(),
			...parameters,
			path,
			"compile",
			...["--root", folder, "--font-path", realpathSync(job.fontsDir), "--ignore-system-fonts"],
			...["--creation-timestamp", String(Math.floor(job.writtenAt / 1000)), "--diagnostic-format", "short"],
			...inputs,
			join(folder, job.template),
			join(folder, job.output),
		],
		// Typst would look for downloaded packages in the home folder. There is none here.
		{ cwd: folder, env: { HOME: folder, LANG: "en_US.UTF-8" }, stdio: ["ignore", "ignore", "pipe"] },
	);
	await new Promise<void>((resolve, reject) => {
		let errors = "";
		let stopped: string | undefined;
		const stop = (reason: string) => {
			stopped ??= reason;
			child.kill("SIGKILL");
		};
		child.stderr!.on("data", (chunk: Buffer) => {
			errors = (errors + chunk.toString("utf8")).slice(-4000);
		});
		const timeoutMs = job.timeoutMs ?? TIMEOUT_MS;
		const timer = setTimeout(() => stop(`Typst was stopped after ${timeoutMs / 1000} s`), timeoutMs);
		const onAbort = () => stop("stopped by the user");
		if (job.signal?.aborted) onAbort();
		job.signal?.addEventListener("abort", onAbort, { once: true });
		const finish = (error?: Error) => {
			clearTimeout(timer);
			job.signal?.removeEventListener("abort", onAbort);
			if (error) reject(error);
			else resolve();
		};
		child.on("error", (error) => finish(error));
		child.on("close", (code) => {
			if (stopped) return finish(new Error(stopped));
			finish(code === 0 ? undefined : new Error(`Typst could not draw the report: ${errors.trim().split(dirname(folder)).join("") || `exit status ${String(code)}`}`));
		});
	});
}
