/**
 * Case workspaces on disk (ADR 0009): which case belongs to a folder, and the
 * only way its records are read and changed.
 *
 * A folder's case lives under `~/.aidi/cases/`, never in the folder. A folder
 * that holds a `case.json` from the earlier layout is its own workspace and is
 * opened as before.
 */
import { createHash, randomUUID } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import {
	type CaseSnapshot,
	type CaseStore,
	createCase,
	InMemoryCaseStore,
	restoreCaseStore,
	snapshotCaseStore,
} from "@aidi/core";

export const CASE_DIRECTORIES = ["evidence", "files", "derived", "audit", "indexes", "reports", "working"] as const;

const CASE_FILE = "case.json";
const FOLDER_FILE = "folder.json";
const LOCK_FILE = "case.lock";
const LOCK_WAIT_MS = 10_000;

/** A problem the user can act on; its message is meant to be shown. */
export class CaseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CaseError";
	}
}

export interface CaseAuditEntry {
	readonly timestamp: string;
	readonly actor: "user" | "agent";
	readonly action:
		| "case-init"
		| "case-folder-changed"
		| "evidence-ingest"
		| "finding-add"
		| "finding-review"
		| "report-generate"
		| "file-score";
	readonly caseId: string;
	readonly subject?: string;
	readonly details?: Readonly<Record<string, unknown>>;
}

/** The folder a case was made for, as it was when the user last confirmed it. */
interface FolderRecord {
	readonly schemaVersion: 1;
	readonly path: string;
	/** Volume number. macOS gives an external volume a new one each time it is attached. */
	readonly device: string;
	readonly inode: string;
	readonly firstSeen: string;
}

/** What Aïdi knows about a folder before it asks anything. */
export type CaseLocation =
	| { readonly kind: "found"; readonly caseDir: string; readonly folder: string }
	/** The folder holds its own case, in the layout used before ADR 0009. */
	| { readonly kind: "own"; readonly caseDir: string; readonly folder: string }
	/** The same folder was a case under another path. */
	| { readonly kind: "moved"; readonly caseDir: string; readonly folder: string; readonly previousPath: string }
	/** Another folder at this path was a case. */
	| { readonly kind: "replaced"; readonly caseDir: string; readonly folder: string }
	/** Not a case yet; `caseDir` is where one would be created. */
	| { readonly kind: "none"; readonly caseDir: string; readonly folder: string }
	/** Too broad, or not the user's data. */
	| { readonly kind: "refused"; readonly folder: string; readonly reason: string };

const SYSTEM_TREES = [
	"/Applications",
	"/Library",
	"/System",
	"/bin",
	"/dev",
	"/opt",
	"/private/etc",
	"/private/var/db",
	"/sbin",
	"/usr",
];
const TOO_BROAD = ["/", "/Users", "/Volumes", "/private", "/private/tmp", "/private/var"];
const INSTEAD = "start aidi in a folder that holds only what you want to examine";

const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}${sep}`);

/** Why this folder may not become a case. */
function refusal(path: string): string | undefined {
	if (inside(realpathSync(homedir()), path) || TOO_BROAD.includes(path)) {
		return `${path} is too broad to be a case; ${INSTEAD}`;
	}
	if (SYSTEM_TREES.some((tree) => inside(path, tree))) return `${path} is a system folder; ${INSTEAD}`;
	return undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | undefined)?.code;
}

function parseFolderRecord(text: string): FolderRecord | undefined {
	try {
		const value = JSON.parse(text) as Partial<Record<keyof FolderRecord, unknown>> | null;
		const { path, device, inode, firstSeen } = value ?? {};
		if (value?.schemaVersion !== 1) return undefined;
		if (typeof path !== "string" || typeof device !== "string") return undefined;
		if (typeof inode !== "string" || typeof firstSeen !== "string") return undefined;
		return { schemaVersion: 1, path, device, inode, firstSeen };
	} catch {
		return undefined;
	}
}

/** Finds and creates the cases under Aïdi's home. */
export class CaseHome {
	private readonly root: string;

	constructor(root: string = join(homedir(), ".aidi")) {
		this.root = root;
	}

	/** What `folder` is to Aïdi. Reads only; never creates anything. */
	locate(folder: string): CaseLocation {
		let path: string;
		try {
			path = realpathSync(folder);
			if (!statSync(path).isDirectory()) throw new CaseError(`${folder} is not a folder`);
		} catch (error) {
			throw error instanceof CaseError ? error : new CaseError(`cannot open ${folder}: ${errorMessage(error)}`);
		}
		const root = existsSync(this.root) ? realpathSync(this.root) : this.root;
		// Checked first: a case under Aïdi's home also holds a case.json.
		const ownStore = inside(path, root) ? `${path} belongs to Aïdi itself; ${INSTEAD}` : undefined;
		if (!ownStore && existsSync(join(path, CASE_FILE))) return { kind: "own", caseDir: path, folder: path };
		const reason = ownStore ?? refusal(path);
		if (reason) return { kind: "refused", folder: path, reason };

		const { device, inode } = this.identity(path);
		const known = this.records();
		const samePath = known.filter(({ record }) => record.path === path);
		const same = samePath.find(({ record }) => record.inode === inode);
		if (same) return { kind: "found", caseDir: same.caseDir, folder: path };
		const replaced = samePath[0];
		if (replaced) return { kind: "replaced", caseDir: replaced.caseDir, folder: path };
		const moved = known.find(({ record }) => record.inode === inode && record.device === device);
		if (moved) return { kind: "moved", caseDir: moved.caseDir, folder: path, previousPath: moved.record.path };
		return { kind: "none", caseDir: this.newCaseDir(path), folder: path };
	}

	/** Creates the case for a folder. The caller has the user's consent. */
	create(
		folder: string,
		options: { readonly name?: string; readonly description?: string; readonly details?: CaseAuditEntry["details"] } = {},
	): string {
		const location = this.locate(folder);
		if (location.kind === "refused") throw new CaseError(location.reason);
		if (location.kind === "found" || location.kind === "own") {
			throw new CaseError(`${location.folder} is already a case: ${location.caseDir}`);
		}
		const caseDir = this.newCaseDir(location.folder);
		const store = new InMemoryCaseStore(
			createCase({
				name: options.name ?? (basename(location.folder).replace(/\p{Cc}/gu, " ").trim() || "case"),
				...(options.description === undefined ? {} : { description: options.description }),
			}),
		);
		// Built aside and renamed, so an interrupted start leaves no half-made case.
		const building = join(this.casesDir(), `.new-${randomUUID()}`);
		mkdirSync(this.casesDir(), { recursive: true, mode: 0o700 });
		mkdirSync(building, { mode: 0o700 });
		try {
			for (const name of CASE_DIRECTORIES) mkdirSync(join(building, name), { mode: 0o700 });
			this.writeRecord(building, location.folder, new Date().toISOString());
			writeSnapshot(building, store);
			renameSync(building, caseDir);
		} catch (error) {
			rmSync(building, { recursive: true, force: true });
			throw new CaseError(`cannot create the case at ${caseDir}: ${errorMessage(error)}`);
		}
		appendCaseAudit(caseDir, {
			timestamp: new Date().toISOString(),
			actor: "user",
			action: "case-init",
			caseId: store.caseRecord.id,
			details: { folder: location.folder, ...options.details },
		});
		return caseDir;
	}

	/** Continues an existing case with a folder that moved or was replaced. The caller has the user's consent. */
	continueWith(caseDir: string, folder: string): void {
		const previous = parseFolderRecord(readFileSync(join(caseDir, FOLDER_FILE), "utf8"));
		const path = realpathSync(folder);
		this.writeRecord(caseDir, path, previous?.firstSeen ?? new Date().toISOString());
		appendCaseAudit(caseDir, {
			timestamp: new Date().toISOString(),
			actor: "user",
			action: "case-folder-changed",
			caseId: readCase(caseDir).caseRecord.id,
			details: { from: previous?.path ?? null, to: path },
		});
	}

	private casesDir(): string {
		return join(this.root, "cases");
	}

	private identity(path: string): { readonly device: string; readonly inode: string } {
		const { dev, ino } = statSync(path, { bigint: true });
		return { device: String(dev), inode: String(ino) };
	}

	private writeRecord(caseDir: string, path: string, firstSeen: string): void {
		const record: FolderRecord = { schemaVersion: 1, path, ...this.identity(path), firstSeen };
		replaceFile(join(caseDir, FOLDER_FILE), `${JSON.stringify(record, null, "\t")}\n`);
	}

	private records(): { readonly caseDir: string; readonly record: FolderRecord }[] {
		let names: string[];
		try {
			names = readdirSync(this.casesDir());
		} catch (error) {
			if (errorCode(error) === "ENOENT") return [];
			throw new CaseError(`cannot read ${this.casesDir()}: ${errorMessage(error)}`);
		}
		return names
			.filter((name) => !name.startsWith("."))
			.sort()
			.flatMap((name) => {
				const caseDir = join(this.casesDir(), name);
				try {
					const record = parseFolderRecord(readFileSync(join(caseDir, FOLDER_FILE), "utf8"));
					return record ? [{ caseDir, record }] : [];
				} catch {
					return [];
				}
			});
	}

	/** `<name>-<id>`, where the id is derived from the path; numbered when an earlier folder there has it. */
	private newCaseDir(path: string): string {
		const label = [...basename(path).normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._-]+/, "")]
			.slice(0, 40)
			.join("");
		const id = createHash("sha256").update(path).digest("hex").slice(0, 12);
		const base = join(this.casesDir(), `${label || "folder"}-${id}`);
		if (!existsSync(base)) return base;
		let number = 2;
		while (existsSync(`${base}-${number}`)) number++;
		return `${base}-${number}`;
	}
}

/** The folder a case under Aïdi's home was made for, or undefined in the earlier layout. */
export function caseFolder(caseDir: string): string | undefined {
	const file = join(caseDir, FOLDER_FILE);
	if (!existsSync(file)) return undefined;
	const record = parseFolderRecord(readFileSync(file, "utf8"));
	if (!record) throw new CaseError(`${file} is damaged`);
	return record.path;
}

function replaceFile(file: string, content: string): void {
	const temp = `${file}.${randomUUID()}.tmp`;
	writeFileSync(temp, content, { mode: 0o600 });
	renameSync(temp, file);
}

function writeSnapshot(caseDir: string, store: CaseStore): void {
	replaceFile(join(caseDir, CASE_FILE), `${JSON.stringify(snapshotCaseStore(store), null, "\t")}\n`);
}

/** The case's records. Restoring validates them, so a damaged or hand-edited file fails closed. */
export function readCase(caseDir: string): InMemoryCaseStore {
	const file = join(caseDir, CASE_FILE);
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new CaseError(`${file} is not readable JSON: ${errorMessage(error)}`);
	}
	try {
		return restoreCaseStore(parsed as CaseSnapshot);
	} catch (error) {
		throw new CaseError(`${file} is not a valid Aïdi case: ${errorMessage(error)}`);
	}
}

/**
 * Changes a case. Two sessions and the `aidi case` commands may share one, so
 * the records are read, changed, and written while holding its lock.
 */
export async function updateCase<T>(caseDir: string, change: (store: InMemoryCaseStore) => T): Promise<T> {
	const release = await lock(caseDir);
	try {
		const store = readCase(caseDir);
		const result = change(store);
		release.check();
		writeSnapshot(caseDir, store);
		return result;
	} finally {
		release();
	}
}

/** Append-only by convention. It is not tamper-evident, and reports must not claim that it is. */
export function appendCaseAudit(caseDir: string, entry: CaseAuditEntry): void {
	appendFileSync(join(caseDir, "audit", "audit.jsonl"), `${JSON.stringify(entry)}\n`, { encoding: "utf8" });
}

interface Release {
	(): void;
	/** Throws if another process took the lock over. */
	check(): void;
}

function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return errorCode(error) !== "ESRCH";
	}
}

async function lock(caseDir: string): Promise<Release> {
	const file = join(caseDir, LOCK_FILE);
	const token = `${process.pid} ${randomUUID()}`;
	const held = () => {
		try {
			return readFileSync(file, "utf8");
		} catch {
			return undefined;
		}
	};
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			const descriptor = openSync(file, "wx", 0o600);
			writeSync(descriptor, token);
			closeSync(descriptor);
			break;
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw new CaseError(`cannot lock the case: ${errorMessage(error)}`);
		}
		const owner = held();
		const pid = Number.parseInt(owner ?? "", 10);
		// Its owner died. If another process also notices, `check` stops the one that lost the lock.
		if (owner !== undefined && Number.isInteger(pid) && !processIsAlive(pid)) {
			if (held() === owner) rmSync(file, { force: true });
			continue;
		}
		if (Date.now() > deadline) {
			throw new CaseError(`another Aïdi process is changing this case; if none is running, delete ${file}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	const release = () => {
		if (held() === token) rmSync(file, { force: true });
	};
	return Object.assign(release, {
		check() {
			if (held() !== token) throw new CaseError("another Aïdi process took over this case; nothing was saved");
		},
	});
}
