/**
 * Generic selector component for extensions.
 * Displays a list of string options with keyboard navigation.
 */

import {
	Box,
	type Component,
	Container,
	getKeybindings,
	Spacer,
	Text,
	type TUI,
	type TuiMouseEvent,
	wrapTextWithAnsi,
} from "@aidi/tui";
import { highlightCode, theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

// A long command in an approval prompt is shown in a fixed window of this many lines so the Allow/Deny options
// below it are never pushed off-screen; the wheel and PageUp/PageDown scroll within that window.
const CODE_WINDOW = 12;
const CODE_PAGE_STEP = CODE_WINDOW - 2;

/**
 * One command line drawn as a full-width background strip with a dim, right-aligned line-number gutter. A line
 * wider than the strip wraps with a hanging indent, so every continuation row lines up under the code rather than
 * under the gutter, which shows only on the first row. The code is wrapped on its own (the gutter width excluded)
 * and each segment reuses the same Box + Text composition as the rest of the prompt, so background and padding match.
 */
class GutteredCodeStrip implements Component {
	private readonly gutter: string;
	private readonly code: string;
	private readonly gutterWidth: number;
	private readonly bgFn: (text: string) => string;

	constructor(gutter: string, code: string, gutterWidth: number, bgFn: (text: string) => string) {
		this.gutter = gutter;
		this.code = code;
		this.gutterWidth = gutterWidth;
		this.bgFn = bgFn;
	}

	invalidate(): void {
		// Stateless: a fresh Box and Text are built on every render, so there is nothing to clear.
	}

	render(width: number): readonly string[] {
		const indent = this.gutterWidth + 2; // the gutter columns plus the two-space separator
		// Wrap the code alone at the width left after the Box padding (1 each side) and the gutter column.
		const codeWidth = Math.max(1, width - 2 - indent);
		const segments = wrapTextWithAnsi(this.code, codeWidth);
		const out: string[] = [];
		segments.forEach((segment, i) => {
			const prefix = i === 0 ? theme.fg("dim", this.gutter) : " ".repeat(this.gutterWidth);
			const strip = new Box(1, 0, this.bgFn);
			strip.addChild(new Text(`${prefix}  ${segment}`, 0, 0));
			out.push(...strip.render(width));
		});
		return out;
	}
}

export interface ExtensionSelectorOptions {
	tui?: TUI;
	timeout?: number;
	onToggleToolsExpanded?: () => void;
	description?: string;
	/** Fuller body shown when expanded with app.tools.expand. Omit to keep the body static. */
	expandedDescription?: string;
	/** Code shown above the description, syntax-highlighted in the given language. */
	code?: string;
	/** Fuller code revealed on expand (app.tools.expand). */
	expandedCode?: string;
	/** Language for highlighting code / expandedCode, e.g. "python". */
	codeLanguage?: string;
}

export class ExtensionSelectorComponent extends Container {
	private options: string[];
	private selectedIndex = 0;
	private listContainer: Container;
	private onSelectCallback: (option: string) => void;
	private onCancelCallback: () => void;
	private titleText: Text;
	private baseTitle: string;
	private countdown: CountdownTimer | undefined;
	private onToggleToolsExpanded: (() => void) | undefined;
	private descriptionContainer: Container;
	private collapsedDescription: string | undefined;
	private expandedDescription: string | undefined;
	private collapsedCode: string | undefined;
	private expandedCode: string | undefined;
	private codeLanguage: string | undefined;
	private descriptionExpanded = false;
	private codeScrollOffset = 0;

	constructor(
		title: string,
		options: string[],
		onSelect: (option: string) => void,
		onCancel: () => void,
		opts?: ExtensionSelectorOptions,
	) {
		super();

		this.options = options;
		this.onSelectCallback = onSelect;
		this.onCancelCallback = onCancel;
		this.onToggleToolsExpanded = opts?.onToggleToolsExpanded;
		this.baseTitle = title;

		this.addChild(new DynamicBorder());
		this.addChild(new Spacer(1));

		this.titleText = new Text(theme.fg("accent", theme.bold(title)), 1, 0);
		this.addChild(this.titleText);
		this.collapsedDescription = opts?.description;
		this.expandedDescription = opts?.expandedDescription;
		this.collapsedCode = opts?.code;
		this.expandedCode = opts?.expandedCode;
		this.codeLanguage = opts?.codeLanguage;
		this.descriptionContainer = new Container();
		if (this.collapsedDescription !== undefined || this.collapsedCode !== undefined) {
			this.addChild(new Spacer(1));
			this.addChild(this.descriptionContainer);
			this.renderDescription();
		}
		this.addChild(new Spacer(1));

		if (opts?.timeout && opts.timeout > 0 && opts.tui) {
			this.countdown = new CountdownTimer(
				opts.timeout,
				opts.tui,
				(s) => this.titleText.setText(theme.fg("accent", theme.bold(`${this.baseTitle} (${s}s)`))),
				() => this.onCancelCallback(),
			);
		}

		this.listContainer = new Container();
		this.addChild(this.listContainer);
		this.addChild(new Spacer(1));
		this.addChild(
			new Text(
				rawKeyHint("↑↓", "navigate") +
					"  " +
					keyHint("tui.select.confirm", "select") +
					"  " +
					keyHint("tui.select.cancel", "cancel"),
				1,
				0,
			),
		);
		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder());

		this.updateList();
	}

	private updateList(): void {
		this.listContainer.clear();

		const maxVisible = 10;
		// Center the window on the selection, then clamp it to the list boundaries.
		const startIndex = Math.max(
			0,
			Math.min(this.selectedIndex - Math.floor(maxVisible / 2), this.options.length - maxVisible),
		);
		const endIndex = Math.min(startIndex + maxVisible, this.options.length);

		for (let i = startIndex; i < endIndex; i++) {
			const isSelected = i === this.selectedIndex;
			const text = isSelected
				? theme.fg("accent", "→ ") + theme.fg("accent", this.options[i])
				: `  ${theme.fg("text", this.options[i])}`;
			this.listContainer.addChild(new Text(text, 1, 0));
		}

		if (startIndex > 0 || endIndex < this.options.length) {
			const scrollInfo = theme.fg("muted", `  (${this.selectedIndex + 1}/${this.options.length})`);
			this.listContainer.addChild(new Text(scrollInfo, 0, 0));
		}
	}

	/** True when a fuller body exists that app.tools.expand can reveal. */
	private canExpand(): boolean {
		return (
			(this.expandedCode !== undefined && this.expandedCode !== this.collapsedCode) ||
			(this.expandedDescription !== undefined && this.expandedDescription !== this.collapsedDescription)
		);
	}

	/** Draws the body: syntax-highlighted code as per-line strips, then the description text, plus the toggle hint. */
	private renderDescription(): void {
		this.descriptionContainer.clear();
		const code = this.descriptionExpanded ? this.expandedCode : this.collapsedCode;
		const body = this.descriptionExpanded ? this.expandedDescription : this.collapsedDescription;
		if (code !== undefined) {
			// The command is shown as a contiguous block of full-width background strips with a dim, right-aligned
			// line-number gutter, which sets it apart from the accent-colored prompt chrome. Box vertical padding is 0,
			// so the strips stack with no blank rows between them. A long command is windowed to CODE_WINDOW lines
			// (scroll with the wheel or PageUp/PageDown) so the Allow/Deny options below are never pushed off-screen.
			// Each strip wraps a wide line with a hanging indent (see GutteredCodeStrip).
			const lines = highlightCode(code, this.codeLanguage);
			const gutterWidth = Math.max(2, String(lines.length).length);
			const maxOffset = Math.max(0, lines.length - CODE_WINDOW);
			if (this.codeScrollOffset > maxOffset) this.codeScrollOffset = maxOffset;
			const start = this.codeScrollOffset;
			const end = Math.min(start + CODE_WINDOW, lines.length);
			lines.slice(start, end).forEach((line, j) => {
				const gutter = String(start + j + 1).padStart(gutterWidth);
				this.descriptionContainer.addChild(
					new GutteredCodeStrip(gutter, line, gutterWidth, (t) => theme.bg("codeStripBg", t)),
				);
			});
			if (lines.length > CODE_WINDOW) {
				const indicator = theme.fg("muted", `  (${start + 1}-${end}/${lines.length}, scroll for more)`);
				this.descriptionContainer.addChild(new Text(indicator, 0, 0));
			}
		}
		if (body !== undefined) {
			if (code !== undefined) this.descriptionContainer.addChild(new Spacer(1));
			for (const line of body.split("\n")) {
				this.descriptionContainer.addChild(new Text(theme.fg("text", line), 1, 0));
			}
		}
		if (this.canExpand()) {
			const hint = keyHint("app.tools.expand", this.descriptionExpanded ? "to collapse" : "to expand");
			this.descriptionContainer.addChild(new Text(theme.fg("dim", hint), 1, 0));
		}
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		if (kb.matches(keyData, "app.tools.expand")) {
			// When this prompt carries a fuller body, Ctrl+O toggles it; otherwise fall back to the global tool-output toggle.
			if (this.canExpand()) {
				this.descriptionExpanded = !this.descriptionExpanded;
				this.codeScrollOffset = 0;
				this.renderDescription();
			} else {
				this.onToggleToolsExpanded?.();
			}
		} else if (kb.matches(keyData, "tui.select.up") || keyData === "k") {
			this.selectedIndex = Math.max(0, this.selectedIndex - 1);
			this.updateList();
		} else if (kb.matches(keyData, "tui.select.down") || keyData === "j") {
			this.selectedIndex = Math.min(this.options.length - 1, this.selectedIndex + 1);
			this.updateList();
		} else if (kb.matches(keyData, "tui.select.confirm") || keyData === "\n") {
			const selected = this.options[this.selectedIndex];
			if (selected) this.onSelectCallback(selected);
		} else if (kb.matches(keyData, "tui.select.cancel")) {
			this.onCancelCallback();
		} else if (keyData === "\x1b[5~") {
			// Page Up scrolls a long command block up a page; a no-op when the command fits or there is none.
			this.scrollCodeBy(-CODE_PAGE_STEP);
		} else if (keyData === "\x1b[6~") {
			this.scrollCodeBy(CODE_PAGE_STEP);
		}
	}

	/**
	 * Scrolls the windowed command block by `delta` logical lines (negative scrolls up), re-rendering when the
	 * offset actually moves. Returns true whenever a scrollable command block exists, so the caller can consume the
	 * event even at a boundary rather than letting it fall through to the chat transcript.
	 */
	private scrollCodeBy(delta: number): boolean {
		const code = this.descriptionExpanded ? this.expandedCode : this.collapsedCode;
		if (code === undefined) return false;
		const total = highlightCode(code, this.codeLanguage).length;
		if (total <= CODE_WINDOW) return false;
		const maxOffset = total - CODE_WINDOW;
		const next = Math.max(0, Math.min(this.codeScrollOffset + delta, maxOffset));
		if (next !== this.codeScrollOffset) {
			this.codeScrollOffset = next;
			this.renderDescription();
		}
		return true;
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		// A long command scrolls within its own window on the wheel. Consuming the event keeps the chat transcript
		// behind this prompt from scrolling instead, which is what made the prompt feel unscrollable.
		if (event.type === "wheel" && this.scrollCodeBy(event.wheelDelta ?? 0)) {
			return {
				handled: true,
				target: {
					component: this,
					originX: event.screenX - event.x,
					originY: event.screenY - event.y,
					width: event.width,
					height: event.height,
				},
			};
		}
		return super.handleMouse(event);
	}

	dispose(): void {
		this.countdown?.dispose();
	}
}
