/**
 * Generic selector component for extensions.
 * Displays a list of string options with keyboard navigation.
 */

import { Box, Container, getKeybindings, Spacer, Text, type TUI } from "@aidi/tui";
import { highlightCode, theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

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
			// Each code line is its own full-width background strip with a dim line-number gutter: it separates the
			// command from the prompt chrome (which is the accent color) and lets the eye tell the lines apart. A blank
			// row between strips keeps them distinct instead of merging into one box.
			const lines = highlightCode(code, this.codeLanguage);
			const gutterWidth = Math.max(2, String(lines.length).length);
			lines.forEach((line, i) => {
				if (i > 0) this.descriptionContainer.addChild(new Spacer(1));
				const gutter = theme.fg("dim", String(i + 1).padStart(gutterWidth));
				const strip = new Box(1, 0, (t) => theme.bg("codeStripBg", t));
				strip.addChild(new Text(`${gutter}  ${line}`, 0, 0));
				this.descriptionContainer.addChild(strip);
			});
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
		}
	}

	dispose(): void {
		this.countdown?.dispose();
	}
}
