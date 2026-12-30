/**
 * Keeps the answer of every tool that looks at the case (ADR 0018). The agent
 * sees the label it was saved under, and cites it in findings and reports.
 *
 * The permission gate calls `begin` for a call it lets through, and `finish`
 * with the answer. A call that was refused looked at nothing and is not here;
 * it is in the permission audit.
 */
import type { ToolRunId, ToolRunStatus } from "@aidi/core";
import { saveRunOutput } from "@aidi/tool-adapters";
import { VERSION } from "../../config.ts";
import type { ToolResultEvent } from "../../core/extensions/types.ts";

/** The tools whose answers say something about the case. */
const EXAMINING: ReadonlySet<string> = new Set([
	"read",
	"grep",
	"find",
	"ls",
	"xonsh",
	"score_file",
	"ida_python",
	"task_output",
	"vm_log",
]);
const MAX_ARGUMENT = 10_000;

type Answer = Pick<ToolResultEvent, "toolCallId" | "content" | "isError"> & { readonly details?: unknown };

function statusOf(answer: Answer, details: Readonly<Record<string, unknown>>): ToolRunStatus {
	if (details.status === "aborted") return "aborted";
	if (answer.isError) return "failed";
	const cut = details.truncated === true || (details.truncation as { truncated?: unknown } | undefined)?.truncated;
	return cut === true ? "truncated" : "completed";
}

export class RunRecords {
	private readonly save: typeof saveRunOutput;
	private readonly begun = new Map<
		string,
		{
			readonly tool: string;
			readonly version: string;
			readonly args: Readonly<Record<string, unknown>>;
			readonly startedAt: number;
		}
	>();

	constructor(save: typeof saveRunOutput = saveRunOutput) {
		this.save = save;
	}

	/**
	 * `args` are what the agent asked for, before the gate put the frozen copy's
	 * path in. Built-in tools have Aïdi's own version.
	 */
	begin(
		toolCallId: string | undefined,
		tool: string,
		args: Readonly<Record<string, unknown>>,
		version: string = VERSION,
	): void {
		if (toolCallId === undefined || !EXAMINING.has(tool)) return;
		const kept = Object.entries(args).map(([name, value]) => [
			name,
			typeof value === "string" ? value.slice(0, MAX_ARGUMENT) : value,
		]);
		this.begun.set(toolCallId, { tool, version, args: Object.fromEntries(kept), startedAt: Date.now() });
	}

	/** Saves the answer and returns what the agent must be told, if anything. */
	async finish(answer: Answer, caseDir: string | undefined): Promise<string | undefined> {
		const call = this.begun.get(answer.toolCallId);
		this.begun.delete(answer.toolCallId);
		if (!call || caseDir === undefined) return undefined;
		const details = (answer.details ?? {}) as Readonly<Record<string, unknown>>;
		// A background command has said nothing yet; `task_output` brings its answer.
		if (details.status === "started" || details.status === "not-approved") return undefined;
		const text = answer.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
		if (text.length === 0) return undefined;
		try {
			const recorded = typeof details.toolRun === "string" ? (details.toolRun as ToolRunId) : undefined;
			const { label } = await this.save(
				caseDir,
				recorded ?? {
					tool: { name: call.tool, version: call.version },
					args: call.args,
					status: statusOf(answer, details),
					startedAt: call.startedAt,
				},
				text,
			);
			return `Saved as ${label}.`;
		} catch (error) {
			// The agent still gets the answer. It must know that nothing can cite it.
			return `This answer was not saved, so nothing can cite it: ${error instanceof Error ? error.message : String(error)}`;
		}
	}
}
