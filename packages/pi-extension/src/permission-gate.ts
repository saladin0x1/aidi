/**
 * Aïdi permission gate — the engine-side UI for intent policy.
 *
 * `@aidi/core` decides allow/ask/deny. This extension renders questions,
 * returns refusals to the engine, and records redacted permission events. It is
 * not a sandbox: evidence immutability, sample execution, canonical paths,
 * argv, and network egress must be enforced again by typed adapters and the
 * execution boundary.
 *
 * Load with: `aidi -e <this file>` (extensions run in-process).
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	EMPTY_POLICY,
	evaluatePermission,
	parsePolicy,
	type PermissionDecision,
	type PermissionPolicy,
	type PermissionRequest,
} from "@aidi/core";

/** Structural contract with the engine's tool_call event. */
interface ToolCallEvent {
	readonly toolName: string;
	readonly input: Record<string, unknown>;
}

/** The UI surface the engine hands handlers; see ctx.ui in the extension docs. */
interface GateUi {
	select(title: string, options: readonly string[]): Promise<string | undefined>;
	input(title: string, placeholder?: string): Promise<string | undefined>;
	notify(message: string, level: "info" | "warning" | "error"): void;
}

interface GateExtensionApi {
	on(
		event: "tool_call",
		handler: (event: ToolCallEvent, ctx: { ui: GateUi }) => Promise<{ block?: boolean; reason?: string } | void>,
	): void;
}

interface LoadedPolicy {
	readonly policy: PermissionPolicy;
	readonly error?: string;
}

interface SessionApproval {
	readonly id: string;
	readonly fingerprint: string;
}

type PermissionAuditSource = PermissionDecision["via"] | "session" | "user";

interface PermissionAuditEntry {
	readonly schemaVersion: 1;
	readonly timestamp: string;
	readonly actor: "system" | "user";
	readonly decision: "allow" | "deny";
	readonly source: PermissionAuditSource;
	readonly scope: "default" | "guard" | "policy" | "once" | "session";
	readonly tool: string;
	readonly requestFingerprint: string;
	readonly argumentKind: "command" | "path" | "none";
	readonly approvalRef?: string;
	readonly reasonProvided?: boolean;
}

function loadPolicy(rulesPath: string): LoadedPolicy {
	if (!existsSync(rulesPath)) return { policy: EMPTY_POLICY };
	try {
		return { policy: parsePolicy(readFileSync(rulesPath, "utf8")) };
	} catch (error) {
		return {
			policy: EMPTY_POLICY,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

/** Extracts the policy request from untrusted tool input, validating types. */
function requestFrom(event: ToolCallEvent): PermissionRequest {
	const input = event.input ?? {};
	const command = typeof input.command === "string" ? input.command : undefined;
	const path =
		typeof input.path === "string"
			? input.path
			: typeof input.file_path === "string"
				? input.file_path
				: undefined;
	return { tool: event.toolName, command, path };
}

/** Exact-request identity without retaining command text or paths. */
function requestFingerprint(request: PermissionRequest): string {
	return createHash("sha256")
		.update(JSON.stringify([request.tool, request.command ?? null, request.path ?? null]))
		.digest("hex");
}

function argumentKind(request: PermissionRequest): PermissionAuditEntry["argumentKind"] {
	if (request.command !== undefined) return "command";
	if (request.path !== undefined) return "path";
	return "none";
}

function summarize(request: PermissionRequest): string {
	return request.command !== undefined
		? `$ ${request.command}`
		: request.path !== undefined
			? request.path
			: "(no arguments)";
}

function appendAudit(auditPath: string, entry: PermissionAuditEntry): string | undefined {
	try {
		mkdirSync(join(auditPath, ".."), { recursive: true });
		appendFileSync(auditPath, `${JSON.stringify(entry)}\n`, { encoding: "utf8" });
		return undefined;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

function recordAudit(ctx: { ui: GateUi }, auditPath: string, entry: PermissionAuditEntry): void {
	const error = appendAudit(auditPath, entry);
	if (error) ctx.ui.notify(`permission audit write failed: ${error}`, "warning");
}

function automaticScope(decision: PermissionDecision): "default" | "guard" | "policy" {
	if (decision.via === "default") return "default";
	if (decision.via === "command-guard") return "guard";
	return "policy";
}

export default function permissionGate(pi: GateExtensionApi): void {
	const agentDir = process.env.AIDI_CODING_AGENT_DIR ?? join(homedir(), ".aidi", "agent");
	const rulesPath = join(agentDir, "permissions.json");
	const auditPath = join(agentDir, "permission-audit.jsonl");
	let lastPolicyError: string | undefined;
	const sessionApprovals = new Map<string, SessionApproval>();

	pi.on("tool_call", async (event, ctx) => {
		// Reload for every call so a newly added deny or revoked allow applies to
		// the next request rather than waiting for the process to restart.
		const loaded = loadPolicy(rulesPath);
		if (loaded.error && loaded.error !== lastPolicyError) {
			ctx.ui.notify(
				`invalid permission policy at ${rulesPath}; using conservative defaults: ${loaded.error}`,
				"warning",
			);
		}
		lastPolicyError = loaded.error;

		const request = requestFrom(event);
		const fingerprint = requestFingerprint(request);
		const decision = evaluatePermission(loaded.policy, request);
		const common = {
			schemaVersion: 1 as const,
			timestamp: new Date().toISOString(),
			tool: request.tool,
			requestFingerprint: fingerprint,
			argumentKind: argumentKind(request),
		};

		if (decision.effect === "allow") {
			recordAudit(ctx, auditPath, {
				...common,
				actor: "system",
				decision: "allow",
				source: decision.via,
				scope: automaticScope(decision),
			});
			return;
		}

		if (decision.effect === "deny") {
			recordAudit(ctx, auditPath, {
				...common,
				actor: "system",
				decision: "deny",
				source: decision.via,
				scope: automaticScope(decision),
			});
			return { block: true, reason: decision.reason };
		}

		// Explicit ask rules are fresh checkpoints. Only an otherwise-unmatched
		// default ask may reuse a user-granted, exact-request session approval.
		const remembered = decision.via === "default" ? sessionApprovals.get(fingerprint) : undefined;
		if (remembered) {
			recordAudit(ctx, auditPath, {
				...common,
				actor: "user",
				decision: "allow",
				source: "session",
				scope: "session",
				approvalRef: remembered.id,
			});
			return;
		}

		const rememberChoice = "Yes, for this session (exact request)";
		const options = [
			"Yes, once",
			...(decision.via === "default" ? [rememberChoice] : []),
			"No, and tell the agent why",
		];
		const choice = await ctx.ui.select(`Aïdi permission: ${request.tool} · ${summarize(request)}`, options);

		if (choice === undefined || choice === "No, and tell the agent why") {
			const reason =
				choice === undefined
					? undefined
					: await ctx.ui.input("Reason for declining (optional — the agent sees it):");
			const trimmedReason = reason?.trim();
			const detail = trimmedReason ? `declined by user — ${trimmedReason}` : "declined by user";
			recordAudit(ctx, auditPath, {
				...common,
				actor: "user",
				decision: "deny",
				source: "user",
				scope: "once",
				reasonProvided: Boolean(trimmedReason),
			});
			return { block: true, reason: detail };
		}

		if (choice === rememberChoice && decision.via === "default") {
			const approval: SessionApproval = {
				id: `approval_${randomUUID()}`,
				fingerprint,
			};
			sessionApprovals.set(fingerprint, approval);
			ctx.ui.notify(`remembered exact request for this session (${approval.id})`, "info");
			recordAudit(ctx, auditPath, {
				...common,
				actor: "user",
				decision: "allow",
				source: "user",
				scope: "session",
				approvalRef: approval.id,
			});
			return;
		}

		recordAudit(ctx, auditPath, {
			...common,
			actor: "user",
			decision: "allow",
			source: "user",
			scope: "once",
		});
		return;
	});
}
