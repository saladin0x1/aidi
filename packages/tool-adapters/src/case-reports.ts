/**
 * The agent's findings and the finished reports of a case (ADR 0018). What a
 * finding or a report may claim is decided before this is called; here it is
 * recorded, with its place in the audit log.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import type { AddFindingInput, CaseStore, EvidenceItem, Finding } from "@aidi/core";
import { appendCaseAudit, CaseError, readCase, updateCase } from "./case-workspace.ts";

/** Above this, a report shows no picture of a file and tries no rule on it. */
const READ_LIMIT = 128 * 1024 ** 2;
const MOST_OTHERS = 200;

export interface CitedFinding extends Pick<AddFindingInput, "claim" | "confidence"> {
	/** The examined file, by the name it has in the case. */
	readonly file: string;
	/** Labels of the saved answers that show it. */
	readonly cites: readonly string[];
	readonly limitations?: readonly string[];
}

/** The newest evidence registered under a name. The agent may also use the path of the frozen copy. */
export function evidenceNamed(store: CaseStore, caseDir: string, name: string): EvidenceItem {
	const files = join(caseDir, "files/");
	const wanted = normalize(name.startsWith(files) ? name.slice(files.length) : name);
	const registered = store.listEvents().filter(({ dataType, attributes }) => dataType === "fs:file:ingested" && attributes.path === wanted);
	const byPath = registered.at(-1);
	const item = byPath
		? store.getEvidence(byPath.evidenceId)
		: store.listEvidence().filter(({ displayName, source }) => displayName === wanted || source.path === wanted).at(-1);
	if (item) return item;
	const known = store.listEvidence().slice(-10).map(({ displayName }) => displayName);
	throw new CaseError(
		`${name} is not evidence of this case${known.length > 0 ? `; it has ${known.join(", ")}` : "; no file was examined yet"}`,
	);
}

/** Saves a conclusion with the answers it rests on. It is `recorded`; only a person confirms it. */
export async function addCitedFinding(caseDir: string, input: CitedFinding): Promise<{ readonly label: string; readonly finding: Finding }> {
	const { caseId, label, finding } = await updateCase(caseDir, (store) => {
		const evidence = evidenceNamed(store, caseDir, input.file);
		const runs = input.cites.map((cite) => {
			const run = store.listToolRuns().find(({ output }) => output?.label === cite);
			if (!run) throw new CaseError(`there is no saved answer ${cite}`);
			return run;
		});
		if (runs.length === 0) throw new CaseError("a finding needs at least one saved answer");
		const events = store.addEvents(
			runs.map((run) => ({
				evidenceId: evidence.id,
				dataType: "aidi:run:cited",
				sourceToolRun: run.id,
				attributes: { label: run.output!.label, sha256: run.output!.sha256 },
			})),
		);
		const finding = store.addFinding({
			claim: input.claim,
			confidence: input.confidence,
			supports: events.map(({ id }) => id),
			toolRuns: runs.map(({ id }) => id),
			limitations: input.limitations ?? [],
		});
		return { caseId: store.caseRecord.id, label: `F${store.listFindings().length}`, finding };
	});
	appendCaseAudit(caseDir, {
		timestamp: new Date().toISOString(),
		actor: "agent",
		action: "finding-add",
		caseId,
		subject: finding.id,
		details: { label, state: finding.state, confidence: finding.confidence, cites: input.cites },
	});
	return { label, finding };
}

/** The bytes of an evidence item, checked against its hash. Undefined when it is too large. */
export function evidenceBytes(caseDir: string, item: EvidenceItem): Buffer | undefined {
	if ((item.sizeBytes ?? 0) > READ_LIMIT) return undefined;
	const frozen = join(caseDir, "evidence", item.hashes.sha256);
	const path = existsSync(frozen) ? frozen : item.source.path;
	const stats = statSync(path, { throwIfNoEntry: false });
	if (!stats?.isFile() || stats.size > READ_LIMIT) return undefined;
	const bytes = readFileSync(path);
	if (createHash("sha256").update(bytes).digest("hex") !== item.hashes.sha256) {
		throw new CaseError(`${item.displayName} is not the file that was registered`);
	}
	return bytes;
}

/**
 * A file that a YARA rule names: evidence, or something the agent made in
 * `working/`, such as an unpacked copy. Nothing else can be named.
 */
export function caseFileBytes(caseDir: string, name: string): Buffer {
	const work = `${join(realpathSync(caseDir), "working")}/`;
	const inWork = name.startsWith(work) ? name.slice(work.length) : name.startsWith("working/") ? name.slice(8) : undefined;
	if (inWork !== undefined) {
		let path: string;
		try {
			path = realpathSync(join(work, inWork));
		} catch {
			throw new CaseError(`there is no file ${name}`);
		}
		// The sandboxed shell can put a link there that leads anywhere.
		if (!path.startsWith(work)) throw new CaseError(`${name} leads out of the case's working folder`);
		const stats = statSync(path);
		if (!stats.isFile() || stats.size > READ_LIMIT) throw new CaseError(`${name} is not a file of at most 128 MiB`);
		return readFileSync(path);
	}
	const bytes = evidenceBytes(caseDir, evidenceNamed(readCase(caseDir), caseDir, name));
	if (!bytes) throw new CaseError(`${name} is too large, or no longer there`);
	return bytes;
}

/** The other files of the case, each content once, to see what else a rule matches. */
export function* otherEvidence(caseDir: string, item: EvidenceItem): Generator<{ readonly name: string; readonly bytes: Buffer }> {
	const seen = new Set([item.hashes.sha256]);
	for (const other of readCase(caseDir).listEvidence()) {
		if (seen.has(other.hashes.sha256)) continue;
		if (seen.size > MOST_OTHERS) return;
		seen.add(other.hashes.sha256);
		const bytes = evidenceBytes(caseDir, other);
		if (bytes) yield { name: other.displayName, bytes };
	}
}

/** A name that is safe in a path and easy to recognize: "Dead on Arrival" is `dead-on-arrival`. */
export function reportSlug(title: string): string {
	const plain = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
	return plain.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "report";
}

/**
 * Makes the next numbered folder in `reports/`, lets `write` fill it, and
 * records the report. An earlier report is never replaced, and one that fails
 * leaves nothing behind.
 */
export async function saveReport(
	caseDir: string,
	details: Readonly<Record<string, unknown>>,
	write: (folder: string) => Promise<void>,
): Promise<string> {
	const reports = join(caseDir, "reports");
	mkdirSync(reports, { recursive: true, mode: 0o700 });
	const building = join(reports, `.new-${process.pid}-${Date.now()}`);
	mkdirSync(building, { mode: 0o700 });
	let folder: string;
	try {
		await write(building);
		for (const name of readdirSync(building)) chmodSync(join(building, name), 0o400);
		const taken = readdirSync(reports).map(Number).filter(Number.isInteger);
		folder = join(reports, String(Math.max(0, ...taken) + 1));
		renameSync(building, folder);
	} catch (error) {
		rmSync(building, { recursive: true, force: true });
		throw error;
	}
	appendCaseAudit(caseDir, {
		timestamp: new Date().toISOString(),
		actor: "agent",
		action: "report-generate",
		caseId: readCase(caseDir).caseRecord.id,
		subject: folder,
		details,
	});
	return folder;
}

/** The PDFs of the newest report, or undefined when the case has none. */
export function latestReport(caseDir: string): { readonly screen: string; readonly print: string } | undefined {
	const reports = join(caseDir, "reports");
	if (!existsSync(reports)) return undefined;
	const newest = Math.max(0, ...readdirSync(reports).map(Number).filter(Number.isInteger));
	if (newest === 0) return undefined;
	const pdfs = readdirSync(join(reports, String(newest))).filter((name) => name.endsWith(".pdf"));
	const print = pdfs.find((name) => name.endsWith("-print.pdf"));
	const screen = pdfs.find((name) => name !== print);
	return screen && print ? { screen: join(reports, String(newest), screen), print: join(reports, String(newest), print) } : undefined;
}
