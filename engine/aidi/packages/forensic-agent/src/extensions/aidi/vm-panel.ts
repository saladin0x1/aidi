/**
 * The VM panel (ADR 0006 decision 9, ADR 0010): the images this Mac can boot
 * and this session's guests, live. `/vms` opens it for the user and the
 * `vm_panel` tool shows it on the agent's behalf.
 *
 * The panel is a view of `GuestSession`, never a second source of truth. Every
 * list shows a bounded window. Console text is written by the guest, so it is
 * reduced to plain, clipped lines before it is drawn.
 */
import type { AvailableImage, GuestRecord, GuestSession } from "@aidi/tool-adapters";
import {
	type Component,
	matchesKey,
	type OverlayHandle,
	replaceControlCharacters,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
} from "@aidi/tui";
import type { ExtensionContext } from "../../core/extensions/types.ts";

const PANEL_WIDTH = 70;
const LIST_ROWS = 10;
const DETAIL_ROWS = 9;
const REFRESH_MS = 1000;
const VIEWS = ["Overview", "Console", "Events"] as const;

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
			| "tui.input.tab",
	): boolean;
}

type Row =
	| { readonly kind: "image"; readonly image: AvailableImage }
	| { readonly kind: "guest"; readonly record: GuestRecord };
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
const rowId = (row: Row) => (row.kind === "image" ? `image ${row.image.recipe}` : `guest ${row.record.guest.vm}`);

export class VmPanel implements Component {
	/** Set by the TUI. */
	focused = false;
	private images: readonly AvailableImage[] = [];
	private selected: string | undefined;
	private open: string | undefined;
	private view = 0;
	/** First visible detail line; undefined follows the end. */
	private scroll: number | undefined;
	private console = { text: "", bytes: 0 };
	private question: Question | undefined;
	private notice: { readonly text: string; readonly tone: "error" | "muted" } | undefined;
	private disposed = false;
	private readonly guests: GuestSession;
	private readonly theme: PanelTheme;
	private readonly keys: PanelKeys;
	private readonly authorize: AuthorizeUser;
	private readonly requestRender: () => void;
	private readonly close: () => void;
	private readonly unsubscribe: () => void;
	private readonly timer: ReturnType<typeof setInterval>;

	constructor(options: {
		readonly guests: GuestSession;
		readonly theme: PanelTheme;
		readonly keys: PanelKeys;
		readonly authorize: AuthorizeUser;
		readonly requestRender: () => void;
		readonly close: () => void;
	}) {
		this.guests = options.guests;
		this.theme = options.theme;
		this.keys = options.keys;
		this.authorize = options.authorize;
		this.requestRender = options.requestRender;
		this.close = options.close;
		this.unsubscribe = this.guests.subscribe(() => this.requestRender());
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

	/** Opens one guest's details, or the list when it does not exist. */
	show(vm: string | undefined): void {
		const row = this.rows().find((other) => rowId(other) === `guest ${vm}`);
		this.selected = row ? rowId(row) : this.selected;
		this.inspect(row ? vm : undefined);
	}

	dispose(): void {
		this.disposed = true;
		clearInterval(this.timer);
		this.unsubscribe();
	}

	invalidate(): void {}

	private async refresh(): Promise<void> {
		const vm = this.record()?.guest.vm;
		if (vm !== undefined) {
			// The guest may be destroyed between two refreshes.
			const console = await this.guests.tail(vm).catch(() => undefined);
			if (console && this.open === vm) this.console = console;
		}
		if (!this.disposed) this.requestRender();
	}

	private rows(): Row[] {
		return [
			...this.images.map((image): Row => ({ kind: "image", image })),
			...this.guests.list().map((record): Row => ({ kind: "guest", record })),
		];
	}

	private record(): GuestRecord | undefined {
		return this.guests.list().find(({ guest }) => guest.vm === this.open);
	}

	private inspect(vm: string | undefined): void {
		this.open = vm;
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
		} else if (matchesKey(data, "q")) this.close();
		else if (this.record()) this.handleDetail(data);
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
			if (row.kind === "guest") this.inspect(row.record.guest.vm);
			else this.askStart(row.image);
		} else if (matchesKey(data, "x") && row.kind === "guest") this.askStop(row.record);
	}

	private handleDetail(data: string): void {
		const record = this.record();
		if (!record) return;
		if (this.keys.matches(data, "tui.select.cancel")) this.inspect(undefined);
		else if (matchesKey(data, "x")) this.askStop(record);
		else if (this.keys.matches(data, "tui.input.tab")) {
			this.view = (this.view + 1) % VIEWS.length;
			this.scroll = undefined;
		} else if (this.keys.matches(data, "tui.select.up")) this.scrollBy(record, -1);
		else if (this.keys.matches(data, "tui.select.down")) this.scrollBy(record, 1);
		else if (this.keys.matches(data, "tui.select.pageUp")) this.scrollBy(record, -DETAIL_ROWS);
		else if (this.keys.matches(data, "tui.select.pageDown")) this.scrollBy(record, DETAIL_ROWS);
	}

	private scrollBy(record: GuestRecord, delta: number): void {
		const end = Math.max(0, this.detailLines(record).length - DETAIL_ROWS);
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
				this.act("vm_start", image.recipe, async () => this.inspect((await this.guests.start(image.recipe)).vm)),
		};
	}

	private askStop({ guest }: GuestRecord): void {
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
		const record = this.record();
		const lines = record ? this.renderDetail(record, inner) : this.renderList(inner);
		const guests = this.guests.list().length;
		const title = record ? `${record.guest.vm} · ${VIEWS[this.view]}` : "Virtual machines";
		const aside = record ? record.guest.state : guests === 0 ? "none running" : `${guests}`;
		// A heavy bright frame marks the panel that has the keyboard, by shape as well as color.
		const border = (text: string) => this.theme.fg(this.focused ? "borderAccent" : "borderMuted", text);
		const [topLeft, topRight, bottomLeft, bottomRight, flat, side] = this.focused
			? ["┏", "┓", "┗", "┛", "━", "┃"]
			: ["╭", "╮", "╰", "╯", "─", "│"];
		const left = ` ${this.theme.bold(this.theme.fg(this.focused ? "accent" : "muted", title))} `;
		const right = ` ${this.theme.fg(record ? this.tone(record) : "dim", aside)} `;
		const rule = flat.repeat(Math.max(1, inner - visibleWidth(left) - visibleWidth(right)));
		return [
			`${border(topLeft)}${left}${border(rule)}${right}${border(topRight)}`,
			...["", ...lines, "", this.footer(record)].map(
				(line) => `${border(side)}${truncateToWidth(line, inner, "…", true)}${border(side)}`,
			),
			border(`${bottomLeft}${flat.repeat(inner)}${bottomRight}`),
		];
	}

	private footer(record: GuestRecord | undefined): string {
		if (this.question)
			return ` ${this.theme.fg("warning", this.question.text)}${this.theme.fg("dim", "  Enter Yes · Esc No")}`;
		if (this.notice)
			return ` ${this.theme.fg(this.notice.tone, sanitizeGuestLine(this.notice.text, PANEL_WIDTH - 4))}`;
		const help = !this.focused
			? "/vms Use this panel · /vms close Hide it"
			: record
				? "Tab View · ↑↓ Scroll · x Stop VM · Esc Back · q Close"
				: "↑↓ Select · Enter Start or open · x Stop VM · Esc or q Close";
		return ` ${this.theme.fg("dim", help)}`;
	}

	private tone({ guest }: GuestRecord): "accent" | "dim" | "error" | "success" | "warning" {
		if (guest.state === "running") return "success";
		if (guest.state === "creating" || guest.state === "booting") return "accent";
		if (guest.state === "stopping") return "warning";
		return guest.state === "stopped" ? "dim" : "error";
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
		lines.push(` ${this.theme.fg("muted", "Available images")}`);
		if (this.images.length === 0) lines.push(this.theme.fg("dim", "    none"));
		rows.forEach((row, index) => {
			if (row.kind !== "image") return;
			const { recipe, status, release, diskBytes } = row.image;
			const size = diskBytes === null ? "" : ` · ${(diskBytes / 1024 ** 3).toFixed(1)} GiB`;
			add(row, index, recipe, this.theme.fg(status === "ready" ? "success" : "dim", status), `${release}${size}`);
		});
		lines.push("", ` ${this.theme.fg("muted", "Virtual machines")}`);
		if (rows.length === this.images.length)
			lines.push(this.theme.fg("dim", "    none; pick an image and press Enter to start one"));
		rows.forEach((row, index) => {
			if (row.kind !== "guest") return;
			const { guest, recipe } = row.record;
			const state = this.theme.fg(this.tone(row.record), guest.state.padEnd(10));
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
	private detailLines(record: GuestRecord): string[] {
		if (VIEWS[this.view] === "Console")
			return this.console.text
				.replace(/\n+$/, "")
				.split("\n")
				.filter((line, i) => i > 0 || line !== "");
		if (VIEWS[this.view] !== "Events") return [];
		return record.events.map(
			({ at, state, reason }) =>
				`${new Date(at).toLocaleTimeString("en-GB")}  ${state}${reason ? ` (${reason})` : ""}`,
		);
	}

	private renderDetail(record: GuestRecord, width: number): string[] {
		const { guest, recipe } = record;
		if (VIEWS[this.view] === "Overview") {
			const field = (label: string, value: string) =>
				` ${this.theme.fg("dim", label.padEnd(12))}${this.theme.fg("text", value)}`;
			return [
				field("State", `${guest.state}${guest.reason ? `: ${sanitizeGuestLine(guest.reason, width - 30)}` : ""}`),
				field("Age", this.age(record) || "unknown"),
				field("Image", recipe ?? "unknown"),
				field("Disk sha256", guest.image ? `${guest.image.slice(0, 16)}…${guest.image.slice(-8)}` : "unknown"),
				field("Hardware", "2 CPUs · 1 GiB of memory"),
				field("Network", "none (air-gapped)"),
				field("Console", `${this.console.bytes} bytes${guest.serialTruncated ? ", later output dropped" : ""}`),
			];
		}
		const lines = this.detailLines(record);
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
	private readonly authorize: (tool: string, resource: string, ui: ExtensionContext["ui"]) => string | undefined;

	constructor(
		guests: GuestSession,
		authorize: (tool: string, resource: string, ui: ExtensionContext["ui"]) => string | undefined,
	) {
		this.guests = guests;
		this.authorize = authorize;
	}

	/** Hides the panel; guests keep running. Returns false when none was open. */
	hide(): boolean {
		const close = this.closePanel;
		close?.();
		return close !== undefined;
	}

	/**
	 * Shows the panel and returns at once. The keyboard moves to it only when the
	 * user opens it, so the agent never takes over what the user is typing.
	 */
	show(ctx: Pick<ExtensionContext, "ui">, options: { readonly focus: boolean; readonly vm?: string }): void {
		if (this.panel) {
			if (options.vm !== undefined) this.panel.show(options.vm);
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
						theme,
						keys,
						authorize: (tool, resource) => this.authorize(tool, resource, ctx.ui),
						requestRender: () => tui.requestRender(),
						close: () => done(),
					});
					if (options.vm !== undefined) this.panel.show(options.vm);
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
