/**
 * A docked plan-review pane in the interactive layout (B32, ADR 0020).
 *
 * The pane sits to the right of the transcript inside an HStack, so the transcript
 * reflows into a narrower column instead of being occluded by a floating overlay.
 * It shows a plan as rendered markdown (a body Component the host builds with the
 * markdown theme, so headings, emphasis, and code are styled), a comment line
 * pinned under the title (type, Enter sends the comment to the agent), and a
 * "← back" control.
 *
 * Every body line is wrapped to the pane width so nothing is cut off and there is
 * no horizontal scrolling: the markdown renderer wraps prose, and a final pass
 * wraps any line it leaves long (code, hashes). The body scrolls vertically with
 * the mouse wheel or PageUp/PageDown; the header (title and comment line) stays
 * pinned. The wrapped result is cached and recomputed only when the width or the
 * content changes. Line-anchored review comes in a later slice.
 */
import {
	type Component,
	Input,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@aidi/tui";
import { theme } from "../theme/theme.ts";

/** Content shown in the pane: a title (the plan file name) and a rendered body, e.g. markdown. */
export interface PlanPaneContent {
	readonly title: string;
	readonly body: Component;
}

/** The close control, rendered on the first row. Clicking it dismisses the pane. */
const BACK_LABEL = "← back";
/** Lines moved per PageUp/PageDown keypress. */
const PAGE_LINES = 10;

export class PlanPane implements Component {
	/** Focus flag, set by the TUI on setFocus. When true, keys route to this pane. */
	focused = false;
	/** Keep viewport keys (scroll, prompt jumps) in the pane while it is focused. */
	readonly capturesViewportInput = true;

	private readonly onBack: () => void;
	private readonly input: Input;
	private content: PlanPaneContent | undefined;
	private scroll = 0;
	// The body wrapped to the pane width, cached so it is recomputed only when the
	// width or the content changes.
	private wrapped: string[] = [];
	private wrappedWidth = -1;
	private wrappedFor: PlanPaneContent | undefined;

	/**
	 * @param onBack - called when the pane is dismissed ("← back" click or Esc).
	 * @param onSubmit - called with a non-empty comment when the user presses Enter.
	 */
	constructor(onBack: () => void, onSubmit: (text: string) => void) {
		this.onBack = onBack;
		this.input = new Input({
			placeholder: "Comment on the plan, Enter to send",
			placeholderStyle: (text) => theme.fg("dim", text),
		});
		this.input.onSubmit = (value) => {
			const text = value.trim();
			this.input.setValue("");
			if (text.length > 0) onSubmit(text);
		};
	}

	/** Loads (or clears) the plan content and scrolls back to the top. */
	setContent(content: PlanPaneContent | undefined): void {
		this.content = content;
		this.scroll = 0;
		this.wrappedWidth = -1;
		this.wrappedFor = undefined;
	}

	render(width: number): readonly string[] {
		// Mirror the pane's focus onto the input so it shows a cursor only when focused.
		this.input.focused = this.focused;
		const title = this.content ? truncateToWidth(this.content.title, width) : "Plan review";
		const header: string[] = [
			theme.fg("dim", BACK_LABEL),
			theme.bold(theme.fg("accent", title)),
			theme.fg("dim", "Comment"),
			...this.input.render(width),
			theme.fg("dim", "─".repeat(Math.max(1, Math.min(width, 48)))),
		];
		if (!this.content) {
			return [
				...header,
				theme.fg("muted", "No plan loaded yet."),
				theme.fg("dim", "The agent opens one here with plan_panel,"),
				theme.fg("dim", "or type /plan to toggle the pane."),
			];
		}
		const lines = this.displayLines(width);
		// Clamp the scroll offset now that the wrapped line count for this width is known.
		this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, lines.length - 1)));
		return [...header, ...lines.slice(this.scroll)];
	}

	/** The body wrapped to `width`, rebuilt only when the width or content changes. */
	private displayLines(width: number): string[] {
		if (!this.content) return [];
		if (this.wrappedWidth === width && this.wrappedFor === this.content) return this.wrapped;
		const safeWidth = Math.max(1, width);
		const out: string[] = [];
		for (const line of this.content.body.render(safeWidth)) {
			// The markdown renderer wraps prose; wrap anything it left wider than the pane (code, hashes).
			if (visibleWidth(line) <= safeWidth) {
				out.push(line);
			} else {
				out.push(...wrapTextWithAnsi(line, safeWidth));
			}
		}
		this.wrapped = out;
		this.wrappedWidth = width;
		this.wrappedFor = this.content;
		return out;
	}

	handleInput(data: string): void {
		switch (data) {
			case "\x1b": // lone Esc closes the pane
				this.onBack();
				return;
			case "\x1b[5~": // PageUp
				this.scrollBy(-PAGE_LINES);
				return;
			case "\x1b[6~": // PageDown
				this.scrollBy(PAGE_LINES);
				return;
			default:
				// Everything else (printable keys, cursor keys, Enter) belongs to the comment line.
				this.input.handleInput(data);
		}
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel") {
			this.scrollBy(event.wheelDelta ?? 0);
			return { handled: true, render: true };
		}
		if (event.type !== "click" || event.button !== "left") return undefined;
		// A left click on the "← back" text (first row, within its width) closes the pane.
		if (event.y === 0 && event.x < visibleWidth(BACK_LABEL)) {
			this.onBack();
			return { handled: true, render: true };
		}
		// A click anywhere else focuses the pane so the user can type a comment.
		return { focus: true };
	}

	invalidate(): void {
		this.input.invalidate();
		this.content?.body.invalidate();
	}

	/** Moves the vertical scroll offset; render clamps the upper bound to the wrapped line count. */
	private scrollBy(delta: number): void {
		this.scroll = Math.max(0, this.scroll + delta);
	}
}
