import type { TuiMouseEvent, TuiMouseEventType } from "@aidi/tui";
import { describe, expect, it } from "vitest";
import { PlanPane } from "../src/modes/interactive/components/plan-pane.ts";

// "← back" is the close control on the first row; its visible width is 6 cells.
function mouseAt(type: TuiMouseEventType, x: number, y: number, overrides: Partial<TuiMouseEvent> = {}): TuiMouseEvent {
	return {
		type,
		button: "left",
		x,
		y,
		screenX: x,
		screenY: y,
		width: 40,
		height: 10,
		shift: false,
		alt: false,
		ctrl: false,
		...overrides,
	};
}

const clickAt = (x: number, y: number, overrides: Partial<TuiMouseEvent> = {}) => mouseAt("click", x, y, overrides);

function makePane() {
	const events: { back: number; comments: string[] } = { back: 0, comments: [] };
	const pane = new PlanPane(
		() => {
			events.back += 1;
		},
		(text) => {
			events.comments.push(text);
		},
	);
	return { pane, events };
}

describe("PlanPane close control", () => {
	it("closes when the '← back' control is clicked", () => {
		const { pane, events } = makePane();
		const result = pane.handleMouse(clickAt(0, 0));
		expect(events.back).toBe(1);
		expect(result).toEqual({ handled: true, render: true });
	});

	it("focuses the pane on a click past '← back' or on another row", () => {
		const { pane, events } = makePane();
		// Column 6 is just past the 6-cell "← back" label.
		expect(pane.handleMouse(clickAt(6, 0))).toEqual({ focus: true });
		expect(pane.handleMouse(clickAt(0, 1))).toEqual({ focus: true });
		expect(events.back).toBe(0);
	});

	it("ignores non-left clicks", () => {
		const { pane, events } = makePane();
		expect(pane.handleMouse(clickAt(0, 0, { button: "right" }))).toBeUndefined();
		expect(events.back).toBe(0);
	});

	it("closes on a lone Esc", () => {
		const { pane, events } = makePane();
		pane.handleInput("\x1b");
		expect(events.back).toBe(1);
		expect(events.comments).toEqual([]);
	});
});

describe("PlanPane comment input", () => {
	it("sends a typed comment to the agent on Enter", () => {
		const { pane, events } = makePane();
		for (const ch of "needs a test") pane.handleInput(ch);
		pane.handleInput("\n");
		expect(events.comments).toEqual(["needs a test"]);
	});

	it("does not send an empty comment", () => {
		const { pane, events } = makePane();
		pane.handleInput("\n");
		expect(events.comments).toEqual([]);
	});
});

describe("PlanPane content and scroll", () => {
	// A stub body Component standing in for the rendered-markdown body the host supplies.
	const body = {
		render: () => Array.from({ length: 50 }, (_, i) => `line ${i}`),
		invalidate: () => {},
	};

	it("accepts content and handles a wheel scroll", () => {
		const { pane } = makePane();
		pane.setContent({ title: "plan.md", body });
		expect(pane.handleMouse(mouseAt("wheel", 2, 2, { wheelDelta: 3 }))).toEqual({ handled: true, render: true });
	});

	it("scrolls with PageUp/PageDown without closing or commenting", () => {
		const { pane, events } = makePane();
		pane.setContent({ title: "plan.md", body });
		pane.handleInput("\x1b[6~"); // PageDown
		pane.handleInput("\x1b[5~"); // PageUp
		expect(events.back).toBe(0);
		expect(events.comments).toEqual([]);
	});
});
