/**
 * Append-only audit log for material actions.
 *
 * One JSON line per action. The file is append-only by convention: the CLI
 * never rewrites or truncates it. It is NOT tamper-evident — an external
 * control (hash chaining, WORM storage) would be needed for that, and the
 * reports say so.
 */
import { appendFileSync } from "node:fs";
import { auditFilePath } from "./layout.ts";

export type AuditAction =
	| "case-init"
	| "evidence-ingest"
	| "finding-add"
	| "finding-review"
	| "report-generate";

export interface AuditEntry {
	readonly timestamp: string;
	readonly actor: "user";
	readonly action: AuditAction;
	readonly caseId: string;
	readonly subject?: string;
	readonly details?: Readonly<Record<string, unknown>>;
}

export function appendAudit(caseDir: string, entry: AuditEntry): void {
	appendFileSync(auditFilePath(caseDir), `${JSON.stringify(entry)}\n`, { encoding: "utf8" });
}
