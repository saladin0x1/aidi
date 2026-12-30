/**
 * Which IDA license file Aïdi may use, chosen by the user in `/login`.
 *
 * Only the path is stored, in `~/.aidi/ida.json`. That file may also name a
 * `serverDir`, to use another copy of the IDA MCP server than the linked one. The license holds the owner's
 * name and email, so it is never copied, shown, logged, or given to the model.
 */
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

const MAX_LICENSE_BYTES = 64 * 1024;
const SETTINGS = "ida.json";

/** License files in the places where they usually are, newest first. */
export function findIdaLicenses(home: string = homedir()): string[] {
	const found: { readonly path: string; readonly at: number }[] = [];
	for (const folder of [join(home, "Downloads"), join(home, ".idapro")]) {
		let names: string[];
		try {
			names = readdirSync(folder);
		} catch {
			// The folder does not exist, or macOS does not allow reading it.
			continue;
		}
		for (const name of names.filter((name) => name.endsWith(".hexlic"))) {
			const path = join(folder, name);
			const stats = statSync(path, { throwIfNoEntry: false });
			if (stats?.isFile()) found.push({ path, at: stats.mtimeMs });
		}
	}
	return found.sort((a, b) => b.at - a.at).map(({ path }) => path);
}

/** A path as people type it, complete it, or drop it into a terminal: quoted, escaped, with `@` or `~`. */
export function typedPath(text: string, home: string = homedir()): string {
	const trimmed = text.trim().replace(/^@/, "");
	const quoted = /^(['"])(.*)\1$/.exec(trimmed);
	const plain = quoted ? quoted[2]! : trimmed.replace(/\\(.)/g, "$1");
	return plain === "~" || plain.startsWith("~/") ? join(home, plain.slice(1)) : plain;
}

/** Folders and license files that continue a typed path, for the suggestions of `/login ida `. */
export function completeLicensePath(typed: string, home: string = homedir()): string[] {
	const slash = typed.lastIndexOf("/");
	const [folder, start] =
		slash === -1 ? ["~/", typed.replace(/^~$/, "")] : [typed.slice(0, slash + 1), typed.slice(slash + 1)];
	const real = typedPath(folder, home);
	if (!isAbsolute(real)) return [];
	try {
		return readdirSync(real, { withFileTypes: true })
			.filter((entry) => entry.name.toLowerCase().startsWith(start.toLowerCase()))
			.filter((entry) => start.startsWith(".") || !entry.name.startsWith("."))
			.filter((entry) => entry.isDirectory() || entry.name.endsWith(".hexlic"))
			.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name))
			.map((entry) => `${folder}${entry.name}${entry.isDirectory() ? "/" : ""}`)
			.slice(0, 50);
	} catch {
		return [];
	}
}

/** Checks that `path` is a license file and remembers it. Throws with a reason that shows none of its content. */
export function saveIdaLicense(path: string, home: string = homedir()): string {
	if (!isAbsolute(path))
		throw new Error("give the full path of the license file, for example ~/Downloads/idapro.hexlic");
	const file = resolve(path);
	if (!file.endsWith(".hexlic")) throw new Error(`${basename(file)} is not a .hexlic file`);
	const stats = statSync(file, { throwIfNoEntry: false });
	if (!stats) throw new Error(`there is no file ${file}`);
	if (!stats.isFile() || stats.size > MAX_LICENSE_BYTES) throw new Error(`${basename(file)} is not an IDA license`);
	let fields: unknown;
	try {
		fields = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		// The parser's message would quote the file.
		throw new Error(`${basename(file)} is not a readable IDA license`);
	}
	const known = typeof fields === "object" && fields !== null ? fields : {};
	if (!["header", "payload", "signature"].every((name) => name in known)) {
		throw new Error(`${basename(file)} is not an IDA license`);
	}

	const { serverDir } = idaSettings(home);
	const folder = join(home, ".aidi");
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const temp = join(folder, `${SETTINGS}.${process.pid}.tmp`);
	writeFileSync(temp, `${JSON.stringify({ schemaVersion: 1, licensePath: file, serverDir }, null, "\t")}\n`, {
		mode: 0o600,
	});
	chmodSync(temp, 0o600);
	renameSync(temp, join(folder, SETTINGS));
	return file;
}

/** What the user chose for IDA. Missing or damaged settings count as no choice. */
export function idaSettings(home: string = homedir()): {
	readonly licensePath?: string | undefined;
	readonly serverDir?: string | undefined;
} {
	try {
		const settings = JSON.parse(readFileSync(join(home, ".aidi", SETTINGS), "utf8")) as Record<string, unknown>;
		if (settings.schemaVersion !== 1) return {};
		const path = (value: unknown) => (typeof value === "string" && isAbsolute(value) ? value : undefined);
		return { licensePath: path(settings.licensePath), serverDir: path(settings.serverDir) };
	} catch {
		return {};
	}
}
