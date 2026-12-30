/**
 * The panel (ADR 0006 decision 9, ADRs 0010 and 0012). `/vms` opens it on the
 * images this Mac can boot and this session's guests, `/tasks` on background
 * tasks and guests, all live. The `vm_panel` tool shows it on the agent's
 * behalf.
 *
 * The panel is a view of `GuestSession` and `TaskSession`, never a second
 * source of truth. Every list shows a bounded window. Console text, commands,
 * and output are untrusted, so they are reduced to plain, clipped lines before
 * they are drawn.
 */
import {
	type AvailableImage,
	type GuestRecord,
	type GuestSession,
	hasEnded,
	hasFailed,
	type TaskRecord,
	type TaskSession,
} from "@aidi/tool-adapters";
import {
	type Component,
	type OverlayHandle,
	replaceControlCharacters,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
} from "@aidi/tui";
import type { ExtensionContext } from "../../core/extensions/types.ts";
import { keyText } from "../../modes/interactive/components/keybinding-hints.ts";

const PANEL_WIDTH = 70;
const LIST_ROWS = 10;
const DETAIL_ROWS = 9;
const REFRESH_MS = 1000;
const VIEWS = { guest: ["Overview", "Console", "Events"], task: ["Output", "Overview"] } as const;

/** What the list shows besides the guests. */
export type PanelScope = "vms" | "tasks";

/** Returns why an action by the user is refused, or undefined when it may go ahead. */
export type AuthorizeUser = (tool: string, resource: string) => string | undefined;

export interface PanelTheme {
	fg(
		token: "accent" | "borderMuted" | "borderAccent" | "dim" | "error" | "muted" | "success" | "text" | "warning",
		text: string,
	): string;
	bold(text: string): string;
}

export interface PanelKeys {
	matches(
		data: string,
		id:
			| "tui.select.up"
			| "tui.select.down"
			| "tui.select.pageUp"
			| "tui.select.pageDown"
			| "tui.select.confirm"
			| "tui.select.cancel"
			| "tui.input.tab"
			| "app.panel.stop"
			| "app.panel.close",
	): boolean;
}

type Row =
	| { readonly kind: "image"; readonly image: AvailableImage }
	| { readonly kind: "guest"; readonly record: GuestRecord }
	| { readonly kind: "task"; readonly task: TaskRecord };
type OpenRow = Exclude<Row, { kind: "image" }>;
type Question = { readonly text: string; readonly yes: () => void };

/** Reduces guest text to one bounded, terminal-safe line. */
export function sanitizeGuestLine(value: string, width: number): string {
	const clean = replaceControlCharacters(stripTerminalSequences(value)).replace(/\s+/gu, " ").trim();
	return stripTerminalSequences(truncateToWidth(clean, Math.max(0, width), "…"));
}

function duration(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	const pad = (value: number) => String(value).padStart(2, "0");
	const hours = Math.floor(seconds / 3600);
	return `${hours > 0 ? `${hours}:` : ""}${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const rowName = (row: Row) =>
	row.kind === "image" ? row.image.recipe : row.kind === "guest" ? row.record.guest.vm : row.task.id;
const rowId = (row: Row) => `${row.kind} ${rowName(row)}`;

export class VmPanel implements Component {
	/** Set by the TUI. */
	focused = false;
	private images: readonly AvailableImage[] = [];
	private scope: PanelScope = "vms";
	private selected: string | undefined;
	/** The row whose details are shown. */
	private open: string | undefined;
	private view = 0;
	/** First visible detail line; undefined follows the end. */
	private scroll: number | undefined;
	/** The newest console text of the open guest, or output of the open task. */
	private console = { text: "", bytes: 0 };
	private question: Question | undefined;
	private notice: { readonly text: string; readonly tone: "error" | "muted" } | undefined;
	private disposed = false;
	private readonly guests: GuestSession;
	private readonly tasks: TaskSession;
	private readonly theme: PanelTheme;
	private readonly keys: PanelKeys;
	private readonly authorize: AuthorizeUser;
	private readonly requestRender: () => void;
	private readonly close: () => void;
	private readonly unsubscribe: () => void;
	private readonly timer: ReturnType<typeof setInterval>;

	constructor(options: {
		readonly guests: GuestSession;
		readonly tasks: TaskSession;
		readonly theme: PanelTheme;
		readonly keys: PanelKeys;
		readonly authorize: AuthorizeUser;
		readonly requestRender: () => void;
		readonly close: () => void;
	}) {
		this.guests = options.guests;
		this.tasks = options.tasks;
		this.theme = options.theme;
		this.keys = options.keys;
		this.authorize = options.authorize;
		this.requestRender = options.requestRender;
		this.close = options.close;
		const stops = [this.guests, this.tasks].map((source) => source.subscribe(() => this.requestRender()));
		this.unsubscribe = () => {
			for (const stop of stops) stop();
		};
		this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
		this.timer.unref();
		void this.load();
	}

	/** Reads the image store again and looks for abandoned guests. */
	async load(): Promise<void> {
		try {
			this.images = await this.guests.images();
			await this.guests.findOrphans();
		} catch (error) {
			this.notice = { text: message(error), tone: "error" };
		}
		if (!this.disposed) this.requestRender();
	}

	/** Opens one guest's details, or the list of `scope` when none is named or it does not exist. */
	show(vm: string | undefined, scope: PanelScope = this.scope): void {
		if (vm === undefined && scope === this.scope) return;
		this.scope = scope;
		const row = this.rows().find((other) => rowId(other) === `guest ${vm}`);
		this.selected = row ? rowId(row) : this.selected;
		this.inspect(row && rowId(row));
	}

	dispose(): void {
		this.disposed = true;
		clearInterval(this.timer);
		this.unsubscribe();
	}

	invalidate(): void {}

	private async refresh(): Promise<void> {
		const row = this.opened();
		if (row) {
			// The guest may be destroyed between two refreshes.
			const newest =
				row.kind === "guest"
					? this.guests.tail(row.record.guest.vm)
					: this.tasks.output(row.task.id).then(({ text }) => ({ text, bytes: row.task.outputBytes }));
			const console = await newest.catch(() => undefined);
			if (console && this.open === rowId(row)) this.console = console;
		}
		if (!this.disposed) this.requestRender();
	}

	private rows(): Row[] {
		return [
			...(this.scope === "vms" ? this.images.map((image): Row => ({ kind: "image", image })) : []),
			// Newest first: the task the user came to look at is usually the last one started.
			...(this.scope === "tasks"
				? [...this.tasks.list()].reverse().map((task): Row => ({ kind: "task", task }))
				: []),
			...this.guests.list().map((record): Row => ({ kind: "guest", record })),
		];
	}

	private opened(): OpenRow | undefined {
		return this.rows().find((row): row is OpenRow => row.kind !== "image" && rowId(row) === this.open);
	}

	private inspect(row: string | undefined): void {
		this.open = row;
		this.view = 0;
		this.scroll = undefined;
		this.console = { text: "", bytes: 0 };
		void this.refresh();
	}

	// ----------------------------------------------------------------- input

	handleInput(data: string): void {
		this.notice = undefined;
		if (this.question) {
			const { yes } = this.question;
			if (this.keys.matches(data, "tui.select.confirm")) {
				this.question = undefined;
				yes();
			} else if (this.keys.matches(data, "tui.select.cancel")) this.question = undefined;
		} else if (this.keys.matches(data, "app.panel.close")) this.close();
		else if (this.opened()) this.handleDetail(data);
		else this.handleList(data);
		this.requestRender();
	}

	private handleList(data: string): void {
		const rows = this.rows();
		const index = Math.max(
			0,
			rows.findIndex((row) => rowId(row) === this.selected),
		);
		const row = rows[index];
		if (this.keys.matches(data, "tui.select.cancel")) {
			this.close();
			return;
		}
		if (!row) return;
		const move = (delta: number) => {
			this.selected = rowId(rows[(index + delta + rows.length) % rows.length] ?? row);
		};
		if (this.keys.matches(data, "tui.select.up")) move(-1);
		else if (this.keys.matches(data, "tui.select.down")) move(1);
		else if (this.keys.matches(data, "tui.select.confirm")) {
			if (row.kind === "image") this.askStart(row.image);
			else this.inspect(rowId(row));
		} else if (this.keys.matches(data, "app.panel.stop") && row.kind !== "image") this.askStop(row);
	}

	private handleDetail(data: string): void {
		const row = this.opened();
		if (!row) return;
		if (this.keys.matches(data, "tui.select.cancel")) this.inspect(undefined);
		else if (this.keys.matches(data, "app.panel.stop")) this.askStop(row);
		else if (this.keys.matches(data, "tui.input.tab")) {
			this.view = (this.view + 1) % VIEWS[row.kind].length;
			this.scroll = undefined;
		} else if (this.keys.matches(data, "tui.select.up")) this.scrollBy(row, -1);
		else if (this.keys.matches(data, "tui.select.down")) this.scrollBy(row, 1);
		else if (this.keys.matches(data, "tui.select.pageUp")) this.scrollBy(row, -DETAIL_ROWS);
		else if (this.keys.matches(data, "tui.select.pageDown")) this.scrollBy(row, DETAIL_ROWS);
	}

	private scrollBy(row: OpenRow, delta: number): void {
		const end = Math.max(0, this.detailLines(row).length - DETAIL_ROWS);
		const next = Math.max(0, Math.min((this.scroll ?? end) + delta, end));
		this.scroll = next >= end ? undefined : next;
	}

	private askStart(image: AvailableImage): void {
		if (image.status !== "ready") {
			const how = `run: aidi vm image bake ${image.recipe}`;
			this.notice = {
				text: image.status === "not baked" ? how : `${image.recipe} has no image for this Mac`,
				tone: "muted",
			};
			return;
		}
		this.question = {
			text: `Start a new VM from ${image.recipe}?`,
			yes: () =>
				this.act("vm_start", image.recipe, async () =>
					this.inspect(`guest ${(await this.guests.start(image.recipe)).vm}`),
				),
		};
	}

	private askStop(row: OpenRow): void {
		if (row.kind === "task") {
			const { id } = row.task;
			if (hasEnded(row.task)) this.notice = { text: `${id} has already ended`, tone: "muted" };
			else
				this.question = {
					text: `Stop ${id}?`,
					yes: () => this.act("task_stop", id, () => this.tasks.stop(id, "user")),
				};
			return;
		}
		const { guest } = row.record;
		this.question = {
			text: guest.state === "orphaned" ? `Delete what is left of ${guest.vm}?` : `Stop ${guest.vm} and delete it?`,
			yes: () => this.act("vm_stop", guest.vm, () => this.guests.destroy(guest.vm)),
		};
	}

	private act(tool: string, resource: string, run: () => Promise<unknown>): void {
		const refusal = this.authorize(tool, resource);
		if (refusal !== undefined) {
			this.notice = { text: refusal, tone: "error" };
			return;
		}
		run().catch((error: unknown) => {
			this.notice = { text: message(error), tone: "error" };
			if (!this.disposed) this.requestRender();
		});
	}

	// ---------------------------------------------------------------- render

	render(width: number): readonly string[] {
		const inner = Math.max(1, width - 2);
		const row = this.opened();
		const lines = row ? this.renderDetail(row, inner) : this.renderList(inner);
		const guests = this.guests.list().length;
		const running = this.tasks.running().length;
		const title = row
			? `${rowName(row)} · ${VIEWS[row.kind][this.view]}`
			: this.scope === "vms"
				? "Virtual machines"
				: "Tasks";
		const count = this.scope === "vms" ? guests : running;
		const aside = row
			? row.kind === "guest"
				? row.record.guest.state
				: this.taskState(row.task)
			: count === 0
				? "none running"
				: this.scope === "vms"
					? `${count}`
					: `${count} running`;
		// A heavy bright frame marks the panel that has the keyboard, by shape as well as color.
		const border = (text: string) => this.theme.fg(this.focused ? "borderAccent" : "borderMuted", text);
		const [topLeft, topRight, bottomLeft, bottomRight, flat, side] = this.focused
			? ["┏", "┓", "┗", "┛", "━", "┃"]
			: ["╭", "╮", "╰", "╯", "─", "│"];
		const left = ` ${this.theme.bold(this.theme.fg(this.focused ? "accent" : "muted", title))} `;
		const right = ` ${this.theme.fg(row ? this.tone(row) : "dim", aside)} `;
		const rule = flat.repeat(Math.max(1, inner - visibleWidth(left) - visibleWidth(right)));
		return [
			`${border(topLeft)}${left}${border(rule)}${right}${border(topRight)}`,
			...["", ...lines, "", this.footer(row)].map(
				(line) => `${border(side)}${truncateToWidth(line, inner, "…", true)}${border(side)}`,
			),
			border(`${bottomLeft}${flat.repeat(inner)}${bottomRight}`),
		];
	}

	private footer(row: OpenRow | undefined): string {
		if (this.question)
			return ` ${this.theme.fg("warning", this.question.text)}${this.theme.fg("dim", "  Enter Yes · Esc No")}`;
		if (this.notice)
			return ` ${this.theme.fg(this.notice.tone, sanitizeGuestLine(this.notice.text, PANEL_WIDTH - 4))}`;
		const stop = keyText("app.panel.stop");
		const close = keyText("app.panel.close");
		const help = !this.focused
			? `/${this.scope} Use this panel · /${this.scope} close Hide it`
			: row
				? `Tab View · ↑↓ Scroll · ${stop} Stop ${row.kind === "guest" ? "VM" : "task"} · Esc Back · ${close} Close`
				: this.scope === "vms"
					? `↑↓ Select · Enter Start or open · ${stop} Stop VM · Esc or ${close} Close`
					: `↑↓ Select · Enter Open · ${stop} Stop · Esc or ${close} Close`;
		return ` ${this.theme.fg("dim", help)}`;
	}

	private tone(row: OpenRow): "accent" | "dim" | "error" | "success" | "warning" {
		if (row.kind === "task") {
			if (!hasEnded(row.task)) return row.task.state === "stopping" ? "warning" : "accent";
			return row.task.state === "stopped" ? "dim" : hasFailed(row.task) ? "error" : "success";
		}
		const { guest } = row.record;
		if (guest.state === "running") return "success";
		if (guest.state === "creating" || guest.state === "booting") return "accent";
		if (guest.state === "stopping") return "warning";
		return guest.state === "stopped" ? "dim" : "error";
	}

	private taskState({ state, exitCode }: TaskRecord): string {
		return state === "exited" ? (exitCode === 0 ? "done" : `exit ${exitCode}`) : state;
	}

	private age(record: GuestRecord): string {
		return record.startedAt === null ? "" : duration(Date.now() - record.startedAt);
	}

	private sides(left: string, right: string, width: number): string {
		return `${left}${" ".repeat(Math.max(2, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
	}

	private renderList(width: number): string[] {
		const rows = this.rows();
		const current = Math.max(
			0,
			rows.findIndex((row) => rowId(row) === this.selected),
		);
		const lines: string[] = [];
		let anchor = 0;
		const add = (row: Row, index: number, name: string, state: string, right: string) => {
			if (index === current) anchor = lines.length;
			const marker = index === current ? this.theme.fg("accent", "›") : " ";
			const label = this.theme.fg("text", name.padEnd(16));
			lines.push(
				this.sides(
					`  ${marker} ${index === current ? this.theme.bold(label) : label}${state}`,
					this.theme.fg("dim", right),
					width,
				),
			);
			return row;
		};
		const others = rows.filter(({ kind }) => kind !== "guest").length;
		lines.push(` ${this.theme.fg("muted", this.scope === "vms" ? "Available images" : "Background tasks")}`);
		if (others === 0) lines.push(this.theme.fg("dim", "    none"));
		rows.forEach((row, index) => {
			if (row.kind !== "task") return;
			const { task } = row;
			const age = duration((task.endedAt ?? Date.now()) - task.startedAt);
			const state = this.theme.fg(this.tone(row), this.taskState(task).padEnd(10));
			const room = width - 4 - 16 - 10 - age.length - 3;
			add(row, index, task.id, `${state}${this.theme.fg("muted", sanitizeGuestLine(task.command, room))}`, age);
		});
		rows.forEach((row, index) => {
			if (row.kind !== "image") return;
			const { recipe, status, release, diskBytes } = row.image;
			const size = diskBytes === null ? "" : ` · ${(diskBytes / 1024 ** 3).toFixed(1)} GiB`;
			add(row, index, recipe, this.theme.fg(status === "ready" ? "success" : "dim", status), `${release}${size}`);
		});
		lines.push("", ` ${this.theme.fg("muted", "Virtual machines")}`);
		if (rows.length === others)
			lines.push(
				this.theme.fg(
					"dim",
					`    none${this.scope === "vms" ? "; pick an image and press Enter to start one" : ""}`,
				),
			);
		rows.forEach((row, index) => {
			if (row.kind !== "guest") return;
			const { guest, recipe } = row.record;
			const state = this.theme.fg(this.tone(row), guest.state.padEnd(10));
			add(
				row,
				index,
				guest.vm,
				`${state}${this.theme.fg("muted", recipe ?? "from an earlier session")}`,
				this.age(row.record),
			);
		});
		const start = Math.max(0, Math.min(anchor - Math.floor(LIST_ROWS / 2), lines.length - LIST_ROWS));
		return lines.slice(start, start + LIST_ROWS);
	}

	/** Lines of the scrollable views; the overview does not scroll. */
	private detailLines(row: OpenRow): string[] {
		const view = VIEWS[row.kind][this.view];
		if (view === "Console" || view === "Output")
			return this.console.text
				.replace(/\n+$/, "")
				.split("\n")
				.filter((line, i) => i > 0 || line !== "");
		if (view !== "Events" || row.kind !== "guest") return [];
		return row.record.events.map(
			({ at, state, reason }) =>
				`${new Date(at).toLocaleTimeString("en-GB")}  ${state}${reason ? ` (${reason})` : ""}`,
		);
	}

	private renderDetail(row: OpenRow, width: number): string[] {
		const field = (label: string, value: string) =>
			` ${this.theme.fg("dim", label.padEnd(12))}${this.theme.fg("text", value)}`;
		if (VIEWS[row.kind][this.view] === "Overview" && row.kind === "task") {
			const { task } = row;
			return [
				field(
					"State",
					`${this.taskState(task)}${task.reason ? `: ${sanitizeGuestLine(task.reason, width - 30)}` : ""}`,
				),
				field(
					"Time",
					`${duration((task.endedAt ?? Date.now()) - task.startedAt)} of ${duration(task.limitMs)} allowed`,
				),
				field("Command", sanitizeGuestLine(task.command, width - 15)),
				field(
					"Output",
					`${task.outputBytes} bytes${task.droppedBytes > 0 ? `, ${task.droppedBytes} left out` : ""}`,
				),
				field("Saved in", `tasks/${task.id}/ in the case folder`),
			];
		}
		if (VIEWS[row.kind][this.view] === "Overview" && row.kind === "guest") {
			const { record } = row;
			const { guest, recipe } = record;
			return [
				field("State", `${guest.state}${guest.reason ? `: ${sanitizeGuestLine(guest.reason, width - 30)}` : ""}`),
				field("Age", this.age(record) || "unknown"),
				field("Image", recipe ?? "unknown"),
				field("Disk sha256", guest.image ? `${guest.image.slice(0, 16)}…${guest.image.slice(-8)}` : "unknown"),
				field("Hardware", "2 CPUs · 1 GiB of memory"),
				field("Network", "none (air-gapped)"),
				field("Your shell", `aidi vm ssh ${guest.vm}`),
				field("Console", `${this.console.bytes} bytes${guest.serialTruncated ? ", later output dropped" : ""}`),
			];
		}
		const lines = this.detailLines(row);
		if (lines.length === 0) return [this.theme.fg("muted", "  Nothing yet")];
		const end = Math.max(0, lines.length - DETAIL_ROWS);
		const start = Math.min(this.scroll ?? end, end);
		return [
			` ${this.theme.fg("dim", `${start + 1}–${Math.min(start + DETAIL_ROWS, lines.length)} of ${lines.length} · ${this.scroll === undefined ? "live" : "paused"}`)}`,
			...lines.slice(start, start + DETAIL_ROWS).map((line) => ` ${sanitizeGuestLine(line, width - 2)}`),
		];
	}
}

/** Keeps at most one panel open. */
export class VmPanelHost {
	private panel: VmPanel | undefined;
	private handle: OverlayHandle | undefined;
	private closePanel: (() => void) | undefined;
	private readonly guests: GuestSession;
	private readonly tasks: TaskSession;
	private readonly authorize: (tool: string, resource: string, ui: ExtensionContext["ui"]) => string | undefined;

	constructor(
		guests: GuestSession,
		tasks: TaskSession,
		authorize: (tool: string, resource: string, ui: ExtensionContext["ui"]) => string | undefined,
	) {
		this.guests = guests;
		this.tasks = tasks;
		this.authorize = authorize;
	}

	/** Records what the user asked for with a command, as for a key in the panel. Returns why it is refused, if it is. */
	refusal(tool: string, resource: string, ui: ExtensionContext["ui"]): string | undefined {
		return this.authorize(tool, resource, ui);
	}

	/** Hides the panel; guests and tasks keep running. Returns false when none was open. */
	hide(): boolean {
		const close = this.closePanel;
		close?.();
		return close !== undefined;
	}

	/**
	 * Shows the panel and returns at once. The keyboard moves to it only when the
	 * user opens it, so the agent never takes over what the user is typing.
	 */
	show(
		ctx: Pick<ExtensionContext, "ui">,
		options: { readonly focus: boolean; readonly vm?: string; readonly scope?: PanelScope },
	): void {
		if (this.panel) {
			// Without a target the user keeps the view they are reading.
			if (options.vm !== undefined || options.scope !== undefined) this.panel.show(options.vm, options.scope);
			void this.panel.load();
			if (options.focus) this.handle?.focus();
			return;
		}
		ctx.ui
			.custom<void>(
				(tui, theme, keys, done) => {
					this.closePanel = () => done();
					this.panel = new VmPanel({
						guests: this.guests,
						tasks: this.tasks,
						theme,
						keys,
						authorize: (tool, resource) => this.authorize(tool, resource, ctx.ui),
						requestRender: () => tui.requestRender(),
						close: () => done(),
					});
					this.panel.show(options.vm, options.scope);
					return this.panel;
				},
				{
					overlay: true,
					overlayOptions: {
						anchor: "center",
						width: PANEL_WIDTH,
						maxHeight: 20,
						margin: 1,
						nonCapturing: !options.focus,
					},
					onHandle: (handle) => {
						this.handle = handle;
					},
				},
			)
			.catch((error: unknown) => ctx.ui.notify(`VM panel failed: ${message(error)}`, "error"))
			.finally(() => {
				this.panel?.dispose();
				this.panel = undefined;
				this.handle = undefined;
				this.closePanel = undefined;
			});
	}
}
