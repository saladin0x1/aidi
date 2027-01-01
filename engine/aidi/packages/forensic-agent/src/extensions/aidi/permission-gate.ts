/**
 * Aïdi permission gate: the engine-side UI for intent policy (ADR 0010).
 *
 * `@aidi/core` decides allow/ask/deny. This module renders questions,
 * returns refusals to the engine, and records redacted permission events. It is
 * not a sandbox: evidence immutability, sample execution, canonical paths,
 * argv, and network egress must be enforced again by typed adapters and the
 * execution boundary.
 *
 * It also registers the `xonsh` tool (ADR 0004), inactive until a tool list
 * names it; the `aidi` launcher's default loadout does. For that tool the
 * decision is made from the command's parsed structure, not its text, and the
 * tool executes only the run this gate approved.
 *
 * `read`, `grep`, and `xonsh` open files of the case folder only after those
 * files are registered as evidence, and get the frozen copies (ADR 0009, see
 * `case-folders.ts`).
 *
 * `score_file` (ADR 0013) gets the same frozen copies, and only those.
 *
 * The answer of every tool that looks at the case is saved (`run-records.ts`),
 * and `finding_add` and `report_write` may state only what those answers show
 * (`report-tools.ts`, ADR 0018).
 *
 * The `vm_*` tools (ADR 0006, decision 15) are registered here too. Starting
 * and destroying a guest asks; listing and reading are allowed by default.
 *
 * It is part of the engine and loads for every agent session; no setting or
 * flag turns it off (see `requiredExtensions`).
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	EMPTY_POLICY,
	evaluatePermission,
	evaluateShellAnalysis,
	type PermissionDecision,
	type PermissionPolicy,
	type PermissionRequest,
	parsePolicy,
	type ShellAnalysis,
} from "@aidi/core";
import { GuestSession, TaskSession } from "@aidi/tool-adapters";
import type { BeforeAgentStartEvent, ToolResultEvent, ToolResultEventResult } from "../../core/extensions/types.ts";
import { type CaseContext, CaseFolders } from "./case-folders.ts";
import { FileScores, registerScoreTool, SCORE_TOOL } from "./file-score-tool.ts";
import { IDA_TOOLS, IdaSession, idaOpenDetails, registerIdaTools } from "./ida-tools.ts";
import { registerPlanTools } from "./plan-tools.ts";
import { REPORT_PROMPT, REPORT_TOOL, type ReportExtensionApi, Reports, registerReportTools } from "./report-tools.ts";
import { RunRecords } from "./run-records.ts";
import { TaskNotices } from "./task-notices.ts";
import { registerTaskTools, TASK_TOOLS, type TaskExtensionApi } from "./task-tools.ts";
import { VmPanelHost } from "./vm-panel.ts";
import { registerVmTools, VM_TOOLS, type VmExtensionApi } from "./vm-tools.ts";
import {
	realXonshAdapter,
	timeLimitSeconds,
	XONSH_PARSE_HINTS,
	XONSH_TOOL,
	XonshCalls,
	xonshToolDefinition,
} from "./xonsh-tool.ts";

/** Structural contract with the engine's tool_call event. */
interface ToolCallEvent {
	readonly toolName: string;
	readonly toolCallId?: string;
	readonly input: Record<string, unknown>;
}

/** The UI surface the engine hands handlers; see ctx.ui in the extension docs. */
interface GateUi {
	select(
		title: string,
		options: readonly string[],
		opts?: {
			description?: string;
			expandedDescription?: string;
			code?: string;
			expandedCode?: string;
			codeLanguage?: string;
		},
	): Promise<string | undefined>;
	input(title: string, placeholder?: string): Promise<string | undefined>;
	notify(message: string, level: "info" | "warning" | "error"): void;
}

interface GateContext extends Omit<CaseContext, "ui"> {
	readonly ui: GateUi & CaseContext["ui"];
	readonly mode?: string;
}

type GateResult = { block?: boolean; reason?: string } | undefined;

/** What the approval prompt shows: the collapsed body lines, and a fuller body revealed on expand (ctrl+o). */
interface GateDisplay {
	readonly summary?: readonly string[];
	readonly detail?: readonly string[];
	/** Code to syntax-highlight above the summary: a preview collapsed, the whole thing expanded. */
	readonly code?: string;
	readonly expandedCode?: string;
	readonly language?: string;
}

interface GateExtensionApi {
	on(event: "tool_call", handler: (event: ToolCallEvent, ctx: GateContext) => Promise<GateResult>): void;
	on(
		event: "tool_result",
		handler: (event: ToolResultEvent, ctx: GateContext) => Promise<ToolResultEventResult | undefined>,
	): void;
	on(event: "session_start", handler: (event: unknown, ctx: GateContext) => Promise<void>): void;
	on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent, ctx: GateContext) => Promise<void>): void;
	registerTool(tool: ReturnType<typeof xonshToolDefinition>): void;
	registerFlag(name: string, options: { type: "boolean"; description: string }): void;
}

export interface PermissionGateOptions {
	/** Replaces the real sandboxed xonsh adapter; used by tests. */
	readonly xonsh?: XonshCalls;
	/** Replaces the real aidi-vmd session; used by tests. */
	readonly guests?: GuestSession;
	/** Replaces this conversation's background tasks; used by tests. */
	readonly tasks?: TaskSession;
	/** Replaces the cases under Aïdi's home; used by tests. */
	readonly cases?: CaseFolders;
	/** Replaces the real file scorer; used by tests. */
	readonly scores?: FileScores;
	/** Replaces the real IDA; used by tests. */
	readonly ida?: IdaSession;
	/** Replaces what draws and opens reports; used by tests. */
	readonly reports?: (cases: CaseFolders) => Reports;
	/** Replaces the saving of answers in the case; used by tests. */
	readonly runs?: RunRecords;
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
	readonly argumentKind: "command" | "path" | "resource" | "none";
	readonly approvalRef?: string;
	readonly reasonProvided?: boolean;
}

/** The built-in tools that look at files. They are not sandboxed, so the gate keeps them in the current folder. */
const LOOKING: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);

/** Asked because of the amount of evidence a call would register, not because of a rule. */
const ASK: PermissionDecision = { effect: "ask", via: "default" };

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
		typeof input.path === "string" ? input.path : typeof input.file_path === "string" ? input.file_path : undefined;
	if (VM_TOOLS.has(event.toolName)) {
		const resource = event.toolName === "vm_start" ? input.recipe : input.vm;
		return { tool: event.toolName, ...(typeof resource === "string" ? { resource } : {}) };
	}
	if (TASK_TOOLS.has(event.toolName)) {
		return { tool: event.toolName, ...(typeof input.task === "string" ? { resource: input.task } : {}) };
	}
	if (IDA_TOOLS.has(event.toolName) && event.toolName !== "ida_open") {
		const text = event.toolName === "ida_python" ? input.code : input.query;
		return { tool: event.toolName, ...(typeof text === "string" ? { resource: text } : {}) };
	}
	return {
		tool: event.toolName,
		command,
		path,
		// A yes without the internet is not a yes with it.
		...(event.toolName === "ida_open" && input.decompiler === true ? { resource: "decompiler" } : {}),
	};
}

/** Exact-request identity without retaining command text or paths. */
function requestFingerprint(request: PermissionRequest): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				request.tool,
				request.command ?? null,
				request.path ?? null,
				...(request.resource === undefined ? [] : [request.resource]),
			]),
		)
		.digest("hex");
}

function argumentKind(request: PermissionRequest): PermissionAuditEntry["argumentKind"] {
	if (request.command !== undefined) return "command";
	if (request.path !== undefined) return "path";
	if (request.resource !== undefined) return "resource";
	return "none";
}

function summarize(request: PermissionRequest): string {
	return request.command !== undefined
		? `$ ${request.command}`
		: request.path !== undefined
			? request.path
			: (request.resource ?? "(no arguments)");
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

function recordAudit(ctx: { ui: Pick<GateUi, "notify"> }, auditPath: string, entry: PermissionAuditEntry): void {
	const error = appendAudit(auditPath, entry);
	if (error) ctx.ui.notify(`permission audit write failed: ${error}`, "warning");
}

function automaticScope(decision: PermissionDecision): "default" | "guard" | "policy" {
	if (decision.via === "default") return "default";
	if (decision.via === "command-guard") return "guard";
	return "policy";
}

function duration(seconds: number): string {
	if (seconds < 120) return `${seconds} seconds`;
	return seconds < 7200 ? `${Math.round(seconds / 60)} minutes` : `${Math.round(seconds / 3600)} hours`;
}

/**
 * Display lines for a parsed shell command, for the approval prompt: one line
 * per program and per Python statement. Shown in the prompt's expanded body;
 * the collapsed body carries only a one-line summary (see summarizeAnalysis).
 */
function describeAnalysis(analysis: ShellAnalysis): string[] {
	if (!analysis.ok) return [`does not parse: ${analysis.error}`];
	return analysis.statements.flatMap((statement) =>
		statement.kind === "python"
			? [`python: ${statement.source}`]
			: statement.commands.map(
					(command) =>
						`runs: ${command.argv
							.map((arg) =>
								arg.kind === "literal" ? arg.value : arg.kind === "redirect" ? arg.source : `@(${arg.source})`,
							)
							.join(" ")}`,
				),
	);
}

/**
 * One line condensing a parsed command for the collapsed prompt: how many
 * statements, how many are Python, and which programs it runs.
 */
function summarizeAnalysis(analysis: ShellAnalysis): string {
	if (!analysis.ok) return `does not parse: ${analysis.error}`;
	const pythonCount = analysis.statements.filter((statement) => statement.kind === "python").length;
	const programs = analysis.statements.flatMap((statement) => (statement.kind === "python" ? [] : statement.commands));
	const names = [
		...new Set(
			programs.map((command) => {
				const head = command.argv[0];
				return head?.kind === "literal" ? head.value : "?";
			}),
		),
	].slice(0, 3);
	const subprocess = `${programs.length} subprocess${programs.length > 0 && names.length > 0 ? ` (${names.join(", ")})` : ""}`;
	const total = analysis.statements.length;
	return `${total} statement${total === 1 ? "" : "s"} · ${pythonCount} Python · ${subprocess} · ${pythonCount > 0 ? "Python always asks" : "asks"}`;
}

export default function permissionGate(
	pi: GateExtensionApi & VmExtensionApi & TaskExtensionApi & ReportExtensionApi,
	options: PermissionGateOptions = {},
): void {
	const agentDir = process.env.AIDI_CODING_AGENT_DIR ?? join(homedir(), ".aidi", "agent");
	const rulesPath = join(agentDir, "permissions.json");
	const auditPath = join(agentDir, "permission-audit.jsonl");
	let lastPolicyError: string | undefined;
	const sessionApprovals = new Map<string, SessionApproval>();
	const tasks = options.tasks ?? new TaskSession();
	const guests = options.guests ?? new GuestSession();
	const cases = options.cases ?? new CaseFolders();
	const xonsh = options.xonsh ?? new XonshCalls(realXonshAdapter, tasks);
	const scores = options.scores ?? new FileScores();
	const runs = options.runs ?? new RunRecords();
	pi.registerTool(xonshToolDefinition(xonsh));
	registerScoreTool(pi, scores);
	const ida = options.ida ?? new IdaSession();
	registerIdaTools(pi, ida);
	registerReportTools(pi, options.reports?.(cases) ?? new Reports(cases));
	pi.registerFlag("permission-gate", {
		type: "boolean",
		description: "Refuse to start unless the permission gate is present",
	});

	/**
	 * Records what the user does directly in the panel. Their keypress is the
	 * approval, but a deny rule still refuses it. Returns the refusal, if any.
	 */
	const authorizeUser = (tool: string, resource: string, ui: Pick<GateUi, "notify">): string | undefined => {
		const request: PermissionRequest = { tool, resource };
		const { policy, error } = loadPolicy(rulesPath);
		if (error)
			ui.notify(`invalid permission policy at ${rulesPath}; using conservative defaults: ${error}`, "warning");
		const decision = evaluatePermission(policy, request);
		const denied = decision.effect === "deny";
		recordAudit({ ui }, auditPath, {
			schemaVersion: 1,
			timestamp: new Date().toISOString(),
			tool,
			requestFingerprint: requestFingerprint(request),
			argumentKind: argumentKind(request),
			actor: denied ? "system" : "user",
			decision: denied ? "deny" : "allow",
			source: denied ? decision.via : "user",
			scope: denied ? automaticScope(decision) : "once",
		});
		return denied ? decision.reason : undefined;
	};
	const panel = new VmPanelHost(guests, tasks, authorizeUser);
	const notices = new TaskNotices(pi);
	registerVmTools(pi, guests, panel, notices);
	registerTaskTools(pi, tasks, guests, panel, notices);
	registerPlanTools(pi);

	/**
	 * Applies a decision: records it, prompts when it asks, and returns a block
	 * result for refusals or undefined when the call may proceed. `details` are
	 * extra lines shown with the question.
	 */
	async function settle(
		ctx: GateContext,
		request: PermissionRequest,
		decision: PermissionDecision,
		display: GateDisplay = {},
	): Promise<{ block: true; reason: string } | undefined> {
		const fingerprint = requestFingerprint(request);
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
			return undefined;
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
			return undefined;
		}

		const rememberChoice = "Yes, for this session (exact request)";
		const choices = [
			"Yes, once",
			...(decision.via === "default" ? [rememberChoice] : []),
			"No, and tell the agent why",
		];
		// The tool name alone is the title (accent); the command/path goes in the body colour, so they read apart.
		const summaryLines = display.summary ?? [summarize(request)];
		const choice = await ctx.ui.select(`Aïdi permission: ${request.tool}`, choices, {
			description: summaryLines.join("\n"),
			expandedDescription: display.detail?.join("\n"),
			code: display.code,
			expandedCode: display.expandedCode,
			codeLanguage: display.language,
		});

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
			return undefined;
		}

		recordAudit(ctx, auditPath, {
			...common,
			actor: "user",
			decision: "allow",
			source: "user",
			scope: "once",
		});
		return undefined;
	}

	/**
	 * xonsh calls are decided from the runner's parse of the exact command,
	 * and an approved run is handed to the tool, which executes nothing else.
	 */
	async function gateXonsh(event: ToolCallEvent, ctx: GateContext, policy: PermissionPolicy): Promise<GateResult> {
		const command = typeof event.input?.command === "string" ? event.input.command : undefined;
		const background = event.input?.background === true;
		const params = {
			command: command ?? "",
			background,
			...(typeof event.input?.timeout === "number" ? { timeout: event.input.timeout } : {}),
		};
		// A remembered approval covers neither another mode nor a longer background run.
		const request: PermissionRequest = {
			tool: event.toolName,
			command,
			...(background ? { resource: `background ${timeLimitSeconds(params)}` } : {}),
		};
		const refuse = async (reason: string) =>
			(await settle(ctx, request, { effect: "deny", reason, via: "default" })) ?? { block: true, reason };
		if (command === undefined || command.trim().length === 0) return refuse("xonsh needs a non-empty command string");
		if (!event.toolCallId) return refuse("xonsh call has no tool call id; refusing to run it");

		if (background) {
			if (ctx.mode === "print" || ctx.mode === "json") {
				return refuse("background tasks need an interactive session: this one ends before they do");
			}
			const refusal = xonsh.backgroundRefusal();
			if (refusal) return refuse(refusal);
		}

		const files = await cases.planShell(ctx, command);
		if (files.kind === "refuse") return refuse(files.reason);
		const prepared = await xonsh.prepare(files.place, command);
		if (!prepared.ok) return refuse(prepared.reason);
		// When the command does not parse, hand the agent the xonsh tips with the error so it can fix and retry.
		if (!prepared.run.analysis.ok) {
			prepared.run.cancel();
			return refuse(`refused: ${prepared.run.analysis.error}\n\n${XONSH_PARSE_HINTS}`);
		}

		const { decision: byRule, reasons } = evaluateShellAnalysis(policy, XONSH_TOOL, prepared.run.analysis);
		const decision = files.question && byRule.effect === "allow" ? ASK : byRule;
		const preamble = [
			...(files.question ? [files.question] : []),
			...(background ? [`keeps running in the background for up to ${duration(timeLimitSeconds(params))}`] : []),
		];
		// Collapsed: a one-line, syntax-highlighted command preview plus a count of what it does.
		// Expanded (ctrl+o): the whole command highlighted, then the per-statement breakdown.
		const commandLines = command.split("\n");
		const firstLine = commandLines[0] ?? "";
		const preview =
			firstLine.length > 100
				? `${firstLine.slice(0, 100)} …`
				: commandLines.length > 1
					? `${firstLine} …`
					: firstLine;
		// Expanded shows the whole command highlighted, so the breakdown keeps only what the text does not already
		// show: any resolved subprocess argv, and the distinct reasons without repeating each statement's source.
		const runs = describeAnalysis(prepared.run.analysis).filter((line) => line.startsWith("runs:"));
		const whyKinds = [...new Set(reasons.map((reason) => reason.split(/ \(|: /)[0].trim()))];
		const display: GateDisplay = {
			code: preview,
			expandedCode: command,
			// xonsh parses as Python first; no xonsh grammar exists, so Python colours the bulk correctly.
			language: "python",
			summary: [...preamble, summarizeAnalysis(prepared.run.analysis)],
			detail: [...preamble, ...runs, ...whyKinds.map((kind) => `why asking: ${kind}`)],
		};
		const blocked = await settle(ctx, request, decision, decision.effect === "ask" ? display : {});
		if (blocked) {
			prepared.run.cancel();
			return decision.effect === "deny" && reasons.length > 0
				? { block: true, reason: `${blocked.reason} (${reasons.join("; ")})` }
				: blocked;
		}
		const refusal = await files.commit(event.toolCallId);
		if (refusal) {
			prepared.run.cancel();
			return { block: true, reason: refusal };
		}
		xonsh.approve(event.toolCallId, params, files.place.caseDir, prepared.run);
		return undefined;
	}

	/** `read`, `grep`, and `score_file` get the frozen copy of a file of the case folder. */
	async function gateContent(event: ToolCallEvent, ctx: GateContext, policy: PermissionPolicy): Promise<GateResult> {
		const request = requestFrom(event);
		const decision = evaluatePermission(policy, request);
		if (decision.effect === "deny") return settle(ctx, request, decision);
		const scoring = event.toolName === SCORE_TOOL || event.toolName === "ida_open";
		const details = event.toolName === "ida_open" ? idaOpenDetails(event.input) : [];
		const files = await cases.planRead(ctx, event.toolName === "grep" ? "grep" : "read", request.path ?? "");
		if (files.kind === "refuse") {
			return settle(ctx, request, { effect: "deny", reason: files.reason, via: "default" });
		}
		if (files.kind === "pass") {
			if (!scoring) return settle(ctx, request, decision);
			const reason = `${event.toolName} needs a file of the case folder, and this path is not one`;
			return settle(ctx, request, { effect: "deny", reason, via: "default" });
		}
		const blocked = await settle(ctx, request, files.question && decision.effect === "allow" ? ASK : decision, {
			summary: [summarize(request), ...(files.question ? [files.question] : []), ...details],
		});
		if (blocked) return blocked;
		const refusal = await files.commit(event.toolCallId);
		if (refusal) return { block: true, reason: refusal };
		event.input.path = files.path;
		if (scoring && event.toolCallId) {
			const file = { caseDir: files.caseDir, path: files.path, name: request.path ?? "" };
			(event.toolName === "ida_open" ? ida : scores).approve(event.toolCallId, file);
		}
		return undefined;
	}

	pi.on("session_start", async (_event, ctx) => {
		// An RPC client cannot answer until startup is over, so it is asked with the first message.
		if (ctx.mode !== "rpc") await cases.open(ctx);
	});
	pi.on("before_agent_start", async (event, ctx) => {
		const { sections, selectedTools } = event.systemPromptOptions;
		sections.case_folder = await cases.describe(ctx);
		if (selectedTools.includes(REPORT_TOOL) && (await cases.caseDir(ctx))) sections.reporting = REPORT_PROMPT;
	});
	pi.on("tool_result", async (event, ctx) => {
		const notes = [...cases.takeNotes(event.toolCallId)];
		const saved = await runs.finish(event, await cases.caseDir(ctx));
		if (saved) notes.push(saved);
		if (notes.length === 0) return undefined;
		return {
			content: [...event.content, { type: "text", text: `[Aïdi: ${notes.join(" ")}]` }],
			// Replacing the content alone would drop it.
			...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
		};
	});

	pi.on("tool_call", async (event, ctx) => {
		// Copied first: the gate puts the path of the frozen copy into the input.
		const asked = { ...event.input };
		const result = await decide(event, ctx);
		const version = event.toolName === XONSH_TOOL ? xonsh.version : undefined;
		if (!result?.block) runs.begin(event.toolCallId, event.toolName, asked, version);
		return result;
	});

	async function decide(event: ToolCallEvent, ctx: GateContext): Promise<GateResult> {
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

		if (event.toolName === XONSH_TOOL) return gateXonsh(event, ctx, loaded.policy);
		if (LOOKING.has(event.toolName)) {
			const request = requestFrom(event);
			const reason = cases.outside(ctx, event.toolName, request.path ?? "");
			if (reason) return settle(ctx, request, { effect: "deny", reason, via: "default" });
		}
		if (["read", "grep", SCORE_TOOL, "ida_open"].includes(event.toolName))
			return gateContent(event, ctx, loaded.policy);

		const request = requestFrom(event);
		const details =
			event.toolName === "vm_start"
				? [
						"starts a disposable Linux VM: 2 CPUs, 1 GiB of memory, no network, no shared folders",
						...(event.input?.window === true ? ["shows its screen in a watch-only window"] : []),
					]
				: event.toolName === "vm_stop"
					? ["shuts the VM down and deletes its disk and console log"]
					: [];
		return settle(ctx, request, evaluatePermission(loaded.policy, request), {
			summary: [summarize(request), ...details],
		});
	}
}
