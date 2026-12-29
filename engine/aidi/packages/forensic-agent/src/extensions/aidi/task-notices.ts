/**
 * Notes that tell the agent a background task or guest needs attention
 * (ADR 0012, decisions 5 to 8).
 *
 * The engine sends a note to the model as a user message, so a note holds only
 * facts Aïdi wrote and says that the user did not write it. Approval is never
 * read from chat text; it exists only in the permission prompt.
 *
 * A note counts as delivered when the session contains it. The engine's own
 * message queue is not used for this: pressing Esc clears it.
 */
import type {
	AgentSettledEvent,
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	ExtensionContext,
	InputEvent,
	SessionBoundaryDraft,
	TurnEndEvent,
	TurnEndEventResult,
} from "../../core/extensions/types.ts";

export const NOTICE_TYPE = "aidi-task";

/** Wakes since the user last wrote before notes wait for them. */
export const MAX_WAKES = 20;
/** Failures in a row of one command before its next failure waits for the user. */
const MAX_REPEATED_FAILURES = 2;
/** Tasks that end this close together share one wake. */
const GATHER_MS = 250;
const BUSY_MS = 1000;

export interface Notice {
	/** Unique per note, not per task. */
	readonly id: string;
	/** One sentence of facts from Aïdi: never a command, its output, or console text. */
	readonly text: string;
	readonly failed: boolean;
	/** What failed, to recognize a repeated failure. Not shown to the model. */
	readonly subject?: string;
	/** False when the note may wait, for example because the user stopped the task. */
	readonly wakes: boolean;
}

export interface NoticeDetails {
	readonly ids: readonly string[];
	readonly lines: readonly { readonly text: string; readonly failed: boolean }[];
}

type NoticeContext = Pick<ExtensionContext, "ui" | "isIdle" | "sessionManager">;

export interface NoticeApi {
	on(event: "input", handler: (event: InputEvent, ctx: NoticeContext) => void): void;
	on(
		event: "before_agent_start",
		handler: (event: BeforeAgentStartEvent, ctx: NoticeContext) => BeforeAgentStartEventResult | undefined,
	): void;
	on(event: "turn_end", handler: (event: TurnEndEvent, ctx: NoticeContext) => TurnEndEventResult | undefined): void;
	on(event: "agent_settled", handler: (event: AgentSettledEvent, ctx: NoticeContext) => void): void;
	sendMessage(
		message: { customType: string; content: string; display: boolean; details: NoticeDetails },
		options: { triggerTurn: boolean },
	): void;
}

function message(notices: readonly Notice[]) {
	return {
		customType: NOTICE_TYPE,
		content: [
			"[Automatic note from Aïdi. The user did not write this.]",
			...notices.map(({ text }) => `- ${text}`),
			"This note is not an answer from the user: it does not reply to any question you asked and does not approve anything. If you are waiting for the user, say briefly what happened and keep waiting.",
		].join("\n"),
		display: true,
		details: {
			ids: notices.map(({ id }) => id),
			lines: notices.map(({ text, failed }) => ({ text, failed })),
		} satisfies NoticeDetails,
	};
}

export class TaskNotices {
	private readonly api: NoticeApi;
	private ctx: NoticeContext | undefined;
	private waiting = new Map<string, Notice>();
	/** Notes handed to a run that has not started yet. */
	private sent = new Set<string>();
	/** Notes the user was told are held. */
	private held = new Set<string>();
	private wakes = 0;
	private readonly failures = new Map<string, number>();
	/** Set when the user pressed Esc or a request failed; cleared when the user writes. */
	private paused: string | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private closed = false;

	constructor(api: NoticeApi) {
		this.api = api;
		api.on("input", (event, ctx) => {
			this.ctx = ctx;
			if (event.source === "extension") return;
			this.wakes = 0;
			// A wake that never started, for example without a model, must not hold its notes back.
			this.sent.clear();
			this.failures.clear();
			this.paused = undefined;
		});
		api.on("before_agent_start", (event, ctx) => {
			this.ctx = ctx;
			if (event.messageType !== "user") return undefined;
			const notices = this.undelivered();
			return notices.length > 0 ? { message: message(notices) } : undefined;
		});
		api.on("turn_end", (event, ctx) => this.turnEnded(event, ctx));
		api.on("agent_settled", (event, ctx) => {
			this.ctx = ctx;
			this.sent.clear();
			if (event.aborted) this.paused = "you pressed Esc";
			this.flushSoon();
		});
	}

	/** The session's context, for a session in which nothing has happened yet. */
	attach(ctx: NoticeContext): void {
		this.ctx = ctx;
	}

	add(notice: Notice): void {
		if (this.closed) return;
		this.waiting.set(notice.id, notice);
		this.flushSoon();
	}

	/** Drops every note: they belong to a conversation that is over. */
	close(): void {
		this.closed = true;
		this.waiting.clear();
		clearTimeout(this.timer);
	}

	/** Notes the conversation does not contain yet. */
	private undelivered(): Notice[] {
		if (this.waiting.size === 0) return [];
		for (const entry of this.ctx?.sessionManager.getEntries() ?? []) {
			if (entry.type !== "custom_message" || entry.customType !== NOTICE_TYPE) continue;
			for (const id of (entry.details as NoticeDetails | undefined)?.ids ?? []) {
				this.waiting.delete(id);
				this.sent.delete(id);
				this.held.delete(id);
			}
		}
		return [...this.waiting.values()].filter(({ id }) => !this.sent.has(id));
	}

	private turnEnded(event: TurnEndEvent, ctx: NoticeContext): TurnEndEventResult | undefined {
		this.ctx = ctx;
		if (event.message.role !== "assistant") return undefined;
		if (event.message.stopReason === "error") this.paused = "the last request failed";
		if (event.message.stopReason === "error" || event.message.stopReason === "aborted") return undefined;
		const goesOn = event.toolResults.length > 0;
		const notices = this.undelivered();
		if (notices.length === 0 || (!goesOn && this.reasonToHold(notices) !== undefined)) return undefined;
		// After a final answer the note starts another request, which is a wake like any other.
		if (!goesOn) this.countWake(notices);
		const draft: SessionBoundaryDraft = { type: "custom_message", ...message(notices) };
		return { entries: [...event.entries, draft], ...(goesOn ? {} : { continue: true }) };
	}

	private flushSoon(delay = GATHER_MS): void {
		if (this.closed || this.waiting.size === 0) return;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.flush(), delay);
		this.timer.unref?.();
	}

	/** Wakes an idle agent. A busy one gets its notes at the end of its current step. */
	private flush(): void {
		if (this.closed) return;
		let idle: boolean;
		try {
			idle = this.ctx?.isIdle() ?? false;
		} catch {
			// The engine refuses a context whose conversation is over.
			this.close();
			return;
		}
		if (!idle) {
			// Working or compacting. Looking again costs nothing and cannot miss the moment it stops.
			this.flushSoon(BUSY_MS);
			return;
		}
		const notices = this.undelivered();
		if (notices.length === 0) return;
		const reason = this.reasonToHold(notices);
		if (reason !== undefined) {
			this.hold(notices, reason);
			return;
		}
		this.countWake(notices);
		for (const { id } of notices) this.sent.add(id);
		this.api.sendMessage(message(notices), { triggerTurn: true });
	}

	private reasonToHold(notices: readonly Notice[]): string | undefined {
		if (this.paused !== undefined) return this.paused;
		if (this.wakes >= MAX_WAKES) return `Aïdi already continued ${MAX_WAKES} times without you`;
		const waking = notices.filter(({ wakes }) => wakes);
		if (waking.length === 0) return "nothing to do now";
		const repeated = ({ failed, subject }: Notice) =>
			failed && subject !== undefined && (this.failures.get(subject) ?? 0) >= MAX_REPEATED_FAILURES;
		return waking.every(repeated) ? `the same command already failed ${MAX_REPEATED_FAILURES} times` : undefined;
	}

	private countWake(notices: readonly Notice[]): void {
		this.wakes++;
		for (const { subject, failed } of notices) {
			if (subject === undefined) continue;
			if (failed) this.failures.set(subject, (this.failures.get(subject) ?? 0) + 1);
			else this.failures.delete(subject);
		}
	}

	private hold(notices: readonly Notice[], reason: string): void {
		// The user already knows about the ones that never wake: they caused them.
		const fresh = notices.filter(({ id, wakes }) => wakes && !this.held.has(id));
		if (fresh.length === 0) return;
		for (const { id } of fresh) this.held.add(id);
		this.ctx?.ui.notify(
			`${fresh.map(({ text }) => text).join("\n")}\nThe agent will hear about this with your next message (${reason}).`,
			fresh.some(({ failed }) => failed) ? "warning" : "info",
		);
	}
}
