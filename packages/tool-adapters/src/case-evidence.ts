/**
 * Registering evidence on first use (ADR 0009, decisions 4 and 5).
 *
 * Before a tool reads a file of the case folder, the file is hashed and a
 * verified, read-only copy is kept in the case. Tools then read the copy
 * through `files/`, a tree with the original names. The original is only ever
 * opened for reading, and links are recorded, never followed.
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import {
	chmod,
	type FileHandle,
	link,
	lstat,
	mkdir,
	open,
	readdir,
	readlink,
	realpath,
	rename,
	rm,
	symlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { type EvidenceItem, type Hashes, systemTimestamp, type ToolIdentity } from "@aidi/core";
import { appendCaseAudit, CaseError, readCase, updateCase } from "./case-workspace.ts";

const run = promisify(execFile);
const COPY_LIMIT_BYTES = 1024 ** 3;
const MAX_ENTRIES = 50_000;
const LISTED = 50;

export interface EvidenceLimits {
	/** Above either bound, the caller asks the user before registering. */
	readonly askAboveFiles: number;
	readonly askAboveBytes: number;
}

export const EVIDENCE_LIMITS: EvidenceLimits = { askAboveFiles: 200, askAboveBytes: 2 * 1024 ** 3 };

interface SurveyedFile {
	/** Path inside the case folder, or the absolute path of a file outside it. */
	readonly name: string;
	readonly path: string;
	readonly size: number;
	readonly signature: string;
}

/** What a tool call would read, and what of it is not registered yet. Nothing has been read. */
export interface EvidenceSurvey {
	readonly pending: readonly SurveyedFile[];
	readonly pendingBytes: number;
	/** Files that are, or will be, kept by reference: too large to copy from another volume. */
	readonly references: readonly { readonly name: string; readonly path: string; readonly registered: boolean }[];
	readonly registered: number;
	readonly links: readonly { readonly name: string; readonly target: string }[];
	readonly skipped: readonly { readonly name: string; readonly reason: string }[];
}

export interface RegisterOptions {
	readonly actor: "user" | "agent";
	readonly tool: ToolIdentity;
	readonly signal?: AbortSignal;
	readonly onProgress?: (progress: {
		readonly name: string;
		readonly file: number;
		readonly files: number;
		readonly bytes: number;
		readonly totalBytes: number;
	}) => void;
}

export interface RegisterResult {
	readonly evidence: readonly EvidenceItem[];
	readonly failed: readonly { readonly name: string; readonly reason: string }[];
}

interface Known {
	readonly sha256: string;
	readonly signature: string;
	readonly storage: "frozen" | "reference";
}

interface Frozen {
	readonly file: SurveyedFile;
	readonly hashes: Hashes;
	readonly storage: Known["storage"];
	readonly attributes: Readonly<Record<string, string | number>>;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | undefined)?.code;
}

interface Stats {
	readonly ino: bigint;
	readonly size: bigint;
	readonly mtimeNs: bigint;
	readonly ctimeNs: bigint;
}

/** Changes whenever the file's content or metadata does. The volume number is left out: it is not stable. */
const signatureOf = ({ ino, size, mtimeNs, ctimeNs }: Stats) => `${ino}:${size}:${mtimeNs}:${ctimeNs}`;

async function hashHandle(handle: FileHandle, onBytes: (count: number) => void, signal?: AbortSignal): Promise<Hashes> {
	const [sha256, md5, sha1] = [createHash("sha256"), createHash("md5"), createHash("sha1")];
	const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
	for (let position = 0; ; ) {
		signal?.throwIfAborted();
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
		if (bytesRead === 0) break;
		position += bytesRead;
		const chunk = buffer.subarray(0, bytesRead);
		for (const hash of [sha256, md5, sha1]) hash.update(chunk);
		onBytes(bytesRead);
	}
	return { sha256: sha256.digest("hex"), md5: md5.digest("hex"), sha1: sha1.digest("hex") };
}

async function copyHandle(handle: FileHandle, target: string, signal?: AbortSignal): Promise<void> {
	const output = await open(target, "wx", 0o600);
	try {
		const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
		for (let position = 0; ; ) {
			signal?.throwIfAborted();
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
			if (bytesRead === 0) break;
			await output.writeFile(buffer.subarray(0, bytesRead));
			position += bytesRead;
		}
	} finally {
		await output.close();
	}
}

/** The evidence of one case folder. */
export class CaseEvidence {
	readonly caseDir: string;
	/** Canonical path of the case folder. */
	readonly folder: string;
	/** The frozen files under their original names. */
	readonly filesDir: string;
	readonly workDir: string;
	private readonly copyLimit: number;
	private cache: { readonly stamp: string; readonly known: Map<string, Known> } | undefined;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(caseDir: string, folder: string, options: { readonly copyLimitBytes?: number } = {}) {
		this.caseDir = realpathSync(caseDir);
		this.folder = realpathSync(folder);
		this.filesDir = join(this.caseDir, "files");
		this.workDir = join(this.caseDir, "working");
		this.copyLimit = options.copyLimitBytes ?? COPY_LIMIT_BYTES;
	}

	/** Runs one survey-and-register at a time, so two calls never register the same file twice. */
	exclusive<T>(work: () => Promise<T>): Promise<T> {
		const next = this.queue.then(work, work);
		this.queue = next.catch(() => {});
		return next;
	}

	/** The name of a path inside the case folder, `""` for the folder itself, or undefined outside it. */
	nameOf(path: string): string | undefined {
		const name = relative(this.folder, path);
		return name === ".." || name.startsWith(`..${sep}`) || isAbsolute(name) ? undefined : name;
	}

	/** Where tools read a name of the case folder. */
	frozenPath(name: string): string {
		return join(this.filesDir, name);
	}

	/**
	 * Lists what reading `name` (a file, a folder, or `""` for all) involves.
	 * Metadata only: no file is opened.
	 */
	async survey(name: string, signal?: AbortSignal): Promise<EvidenceSurvey> {
		const found: (SurveyedFile & { readonly device: bigint })[] = [];
		const links: { name: string; target: string }[] = [];
		const skipped: { name: string; reason: string }[] = [];
		const seen = new Map<string, string>();
		let entries = 0;

		const visit = async (current: string): Promise<void> => {
			signal?.throwIfAborted();
			if (++entries > MAX_ENTRIES) {
				throw new CaseError(`${this.folder} holds more than ${MAX_ENTRIES} entries; start aidi in a subfolder`);
			}
			const path = join(this.folder, current);
			try {
				const stats = await lstat(path, { bigint: true });
				if (stats.isSymbolicLink()) links.push({ name: current, target: await readlink(path) });
				else if (stats.isDirectory()) {
					for (const child of (await readdir(path)).sort()) await visit(join(current, child));
				} else if (stats.isFile()) {
					// The case volume may ignore case, so two such names would be one file there.
					const key = current.normalize("NFC").toLowerCase();
					const twin = seen.get(key);
					if (twin !== undefined) skipped.push({ name: current, reason: `its name differs from ${twin} only in case` });
					else {
						seen.set(key, current);
						found.push({
							name: current,
							path,
							size: Number(stats.size),
							signature: signatureOf(stats),
							device: stats.dev,
						});
					}
				} else skipped.push({ name: current, reason: "not a regular file" });
			} catch (error) {
				if (error instanceof CaseError || signal?.aborted) throw error;
				skipped.push({ name: current, reason: errorMessage(error) });
			}
		};
		await visit(name);

		const known = this.known();
		const caseVolume = statSync(this.caseDir, { bigint: true }).dev;
		const pending: SurveyedFile[] = [];
		const references: { name: string; path: string; registered: boolean }[] = [];
		for (const { device, ...file } of found) {
			const registration = known.get(file.name);
			const registered = this.isCurrent(file, registration);
			if (!registered) pending.push(file);
			const byReference = registered
				? registration?.storage === "reference"
				: device !== caseVolume && file.size > this.copyLimit;
			if (byReference) references.push({ name: file.name, path: file.path, registered });
		}
		return {
			pending,
			pendingBytes: pending.reduce((sum, { size }) => sum + size, 0),
			references,
			registered: found.length - pending.length,
			links,
			skipped,
		};
	}

	/** Surveys one file by path, inside or outside the case folder. For `aidi case ingest`. */
	async surveyFile(path: string): Promise<EvidenceSurvey> {
		const full = resolve(path);
		let stats: Awaited<ReturnType<typeof lstat>>;
		try {
			stats = await lstat(full);
		} catch {
			throw new CaseError(`no such file: ${full}`);
		}
		if (stats.isSymbolicLink()) throw new CaseError(`${full} is a link; links are not followed, name its target`);
		if (!stats.isFile()) throw new CaseError(`not a regular file: ${full}`);
		const real = join(await realpath(dirname(full)), basename(full));
		const name = this.nameOf(real);
		if (name) return this.survey(name);
		const exact = await lstat(real, { bigint: true });
		const file = { name: real, path: real, size: Number(exact.size), signature: signatureOf(exact) };
		const current = this.known().get(real)?.signature === file.signature;
		return {
			pending: current ? [] : [file],
			pendingBytes: current ? 0 : file.size,
			references: [],
			registered: current ? 1 : 0,
			links: [],
			skipped: [],
		};
	}

	/**
	 * Hashes, freezes, and records the pending files. What was finished before
	 * an abort stays recorded. A file that fails is reported, not hidden.
	 */
	async register(survey: EvidenceSurvey, options: RegisterOptions): Promise<RegisterResult> {
		const { signal, onProgress } = options;
		const done: Frozen[] = [];
		const failed: { name: string; reason: string }[] = [];
		let bytes = 0;
		for (const [index, file] of survey.pending.entries()) {
			if (signal?.aborted) break;
			const report = () =>
				onProgress?.({
					name: file.name,
					file: index + 1,
					files: survey.pending.length,
					bytes,
					totalBytes: survey.pendingBytes,
				});
			report();
			try {
				done.push(
					await this.freeze(
						file,
						(count) => {
							bytes += count;
							report();
						},
						signal,
					),
				);
			} catch (error) {
				if (signal?.aborted) break;
				failed.push({ name: file.name, reason: errorMessage(error) });
			}
		}
		const evidence = done.length > 0 || failed.length > 0 ? await this.record(done, failed, survey, options) : [];
		signal?.throwIfAborted();
		return { evidence, failed };
	}

	/** Hashes a file kept by reference again. Fails closed when it is not the registered one. */
	async verifyReference(name: string, options: Pick<RegisterOptions, "signal" | "onProgress"> = {}): Promise<void> {
		const expected = this.known().get(name);
		const path = join(this.folder, name);
		const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const totalBytes = (await handle.stat()).size;
			let bytes = 0;
			const { sha256 } = await hashHandle(
				handle,
				(count) => {
					bytes += count;
					options.onProgress?.({ name, file: 1, files: 1, bytes, totalBytes });
				},
				options.signal,
			);
			if (sha256 !== expected?.sha256) {
				throw new CaseError(`${name} is not the file that was registered, and the case holds no copy of it`);
			}
		} finally {
			await handle.close();
		}
	}

	// ----------------------------------------------------------------- state

	/** The newest registration of each name, from the case's own events. */
	private known(): Map<string, Known> {
		const { ino, size, mtimeNs } = statSync(join(this.caseDir, "case.json"), { bigint: true });
		const stamp = `${ino}:${size}:${mtimeNs}`;
		if (this.cache?.stamp === stamp) return this.cache.known;
		const known = new Map<string, Known>();
		for (const { dataType, attributes } of readCase(this.caseDir).listEvents()) {
			const { path, signature, storage, sha256 } = attributes;
			if (dataType !== "fs:file:ingested" || typeof path !== "string" || typeof signature !== "string") continue;
			if (typeof sha256 !== "string" || (storage !== "frozen" && storage !== "reference")) continue;
			known.set(path, { sha256, signature, storage });
		}
		this.cache = { stamp, known };
		return known;
	}

	private isCurrent(file: SurveyedFile, known: Known | undefined): boolean {
		if (known?.signature !== file.signature) return false;
		try {
			const entry = lstatSync(this.frozenPath(file.name));
			if (known.storage === "reference") return entry.isSymbolicLink();
			// The tree must show this very copy, not another file whose name differs only in case.
			return entry.ino === lstatSync(join(this.caseDir, "evidence", known.sha256)).ino;
		} catch {
			return false;
		}
	}

	// ---------------------------------------------------------------- freeze

	private async freeze(file: SurveyedFile, onBytes: (count: number) => void, signal?: AbortSignal): Promise<Frozen> {
		const parent = dirname(file.path);
		if ((await realpath(parent)) !== parent) throw new CaseError("a folder on its path became a link");
		const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		const incoming = join(this.caseDir, "evidence", `.incoming-${randomUUID()}`);
		try {
			const before = await handle.stat({ bigint: true });
			if (!before.isFile()) throw new CaseError("not a regular file");
			const storage = await this.keepCopy(file, handle, incoming, before.dev, signal);
			// A copy is read a second time, so each pass is half of the progress.
			const onPass = storage === "frozen" ? (count: number) => onBytes(count / 2) : onBytes;
			const hashes = await hashHandle(handle, onPass, signal);
			if (signatureOf(await handle.stat({ bigint: true })) !== signatureOf(before)) {
				throw new CaseError("it changed while it was being read");
			}
			if (storage === "frozen") {
				const copy = await open(incoming, constants.O_RDONLY | constants.O_NOFOLLOW);
				try {
					const { sha256 } = await hashHandle(copy, onPass, signal);
					if (sha256 !== hashes.sha256) throw new CaseError("the copy does not match the original");
				} finally {
					await copy.close();
				}
				await this.settle(incoming, hashes.sha256);
			}
			await this.place(file, storage, hashes.sha256);
			return {
				file: { ...file, size: Number(before.size), signature: signatureOf(before) },
				hashes,
				storage,
				attributes: {
					modeOctal: (Number(before.mode) & 0o7777).toString(8),
					modifiedNs: String(before.mtimeNs),
					metadataChangedNs: String(before.ctimeNs),
					createdNs: String(before.birthtimeNs),
					...(await extendedAttributes(file.path)),
				},
			};
		} finally {
			await handle.close();
			await rm(incoming, { force: true });
		}
	}

	/** Copies the file next to the evidence: a clone on the same volume, a copy from another one if it is small. */
	private async keepCopy(
		file: SurveyedFile,
		handle: FileHandle,
		incoming: string,
		device: bigint,
		signal?: AbortSignal,
	): Promise<Known["storage"]> {
		if (device === statSync(this.caseDir, { bigint: true }).dev) {
			try {
				// clonefile(2). Node's own clone flag is not supported on macOS; -P keeps a link a link.
				await run("/bin/cp", ["-c", "-P", "--", file.path, incoming], signal ? { signal } : {});
				return "frozen";
			} catch (error) {
				if (signal?.aborted) throw error;
				await rm(incoming, { force: true });
			}
		}
		if (file.size > this.copyLimit) return "reference";
		await copyHandle(handle, incoming, signal);
		return "frozen";
	}

	/** Makes the copy read-only and names it by its hash. */
	private async settle(incoming: string, sha256: string): Promise<void> {
		const target = join(this.caseDir, "evidence", sha256);
		const finish = async () => {
			await chmod(incoming, 0o400);
			if (!existsSync(target)) await rename(incoming, target);
		};
		try {
			await finish();
		} catch (error) {
			if (errorCode(error) !== "EPERM" && errorCode(error) !== "EACCES") throw error;
			// The clone inherited a lock flag or an access list from the original.
			await run("/usr/bin/chflags", ["nouchg", incoming]);
			await run("/bin/chmod", ["-N", incoming]);
			await finish();
		}
	}

	/** Shows the file in the `files/` tree. Files outside the case folder have no place there. */
	private async place(file: SurveyedFile, storage: Known["storage"], sha256: string): Promise<void> {
		if (isAbsolute(file.name)) return;
		const target = this.frozenPath(file.name);
		const temp = join(this.caseDir, "evidence", `.link-${randomUUID()}`);
		// An earlier version may have been a file where this one has a folder, or the reverse.
		let ancestor = this.filesDir;
		for (const part of dirname(file.name).split(sep)) {
			ancestor = join(ancestor, part);
			const stats = await lstat(ancestor).catch(() => undefined);
			if (stats && !stats.isDirectory()) await rm(ancestor, { force: true });
		}
		await mkdir(dirname(target), { recursive: true, mode: 0o700 });
		const existing = await lstat(target).catch(() => undefined);
		if (existing?.isDirectory()) await rm(target, { recursive: true, force: true });
		try {
			if (storage === "reference") await symlink(file.path, temp);
			else await link(join(this.caseDir, "evidence", sha256), temp);
			await rename(temp, target);
		} finally {
			// rename(2) leaves the source when both names already are the same file.
			await rm(temp, { force: true });
		}
	}

	private async record(
		done: readonly Frozen[],
		failed: readonly { readonly name: string; readonly reason: string }[],
		survey: EvidenceSurvey,
		{ actor, tool }: RegisterOptions,
	): Promise<EvidenceItem[]> {
		const { caseId, evidence } = await updateCase(this.caseDir, (store) => {
			const now = () => systemTimestamp(Date.now());
			const toolRun = store.recordToolRun({
				tool,
				args: {
					algorithms: "sha256,md5,sha1",
					folder: this.folder,
					files: done.length,
					// Bounded; the counts are exact.
					links: survey.links.length,
					linkTargets: survey.links.slice(0, LISTED),
					skipped: survey.skipped.length + failed.length,
					skippedReasons: [...failed, ...survey.skipped].slice(0, LISTED),
				},
				status: failed.length > 0 && done.length === 0 ? "failed" : "completed",
				endedAt: now(),
			});
			return {
				caseId: store.caseRecord.id,
				evidence: done.map(({ file, hashes, storage, attributes }) => {
					const item = store.registerEvidence({
						displayName: basename(file.name),
						hashes,
						sizeBytes: file.size,
						source: { kind: "file", path: file.path, acquiredBy: actor, acquiredAt: now() },
					});
					store.addEvent({
						evidenceId: item.id,
						dataType: "fs:file:ingested",
						sourceToolRun: toolRun.id,
						timestamp: now(),
						timestampDesc: "hash_registered",
						attributes: {
							...hashes,
							sizeBytes: file.size,
							path: file.name,
							signature: file.signature,
							storage,
							...attributes,
						},
					});
					return item;
				}),
			};
		});
		for (const item of evidence) {
			appendCaseAudit(this.caseDir, {
				timestamp: new Date().toISOString(),
				actor,
				action: "evidence-ingest",
				caseId,
				subject: item.id,
				details: { displayName: item.displayName, sha256: item.hashes.sha256 },
			});
		}
		return evidence;
	}
}

/** Names of the extended attributes and the quarantine record, as the original has them. */
async function extendedAttributes(path: string): Promise<Record<string, string>> {
	try {
		const names = (await run("/usr/bin/xattr", ["-s", path])).stdout.split("\n").filter((name) => name.length > 0);
		if (names.length === 0) return {};
		const quarantine = names.includes("com.apple.quarantine")
			? (await run("/usr/bin/xattr", ["-s", "-p", "com.apple.quarantine", path])).stdout.trim()
			: undefined;
		return {
			extendedAttributes: names.join(",").slice(0, 1000),
			...(quarantine === undefined ? {} : { quarantine: quarantine.slice(0, 1000) }),
		};
	} catch (error) {
		return { extendedAttributes: `not read: ${errorMessage(error).slice(0, 200)}` };
	}
}
