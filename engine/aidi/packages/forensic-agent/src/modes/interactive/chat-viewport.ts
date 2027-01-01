import { type Component, HStack, ScrollView, type ScrollViewScrollbar, VStack } from "@aidi/tui";

export interface ChatViewportOptions {
	readonly document: Component;
	readonly pendingMessages: Component;
	readonly status: Component;
	readonly editor: Component;
	readonly footer: Component;
	readonly widgetsAbove?: Component;
	readonly widgetsBelow?: Component;
	readonly scrollbar?: ScrollViewScrollbar;
	readonly scrollbarTrackStyle?: (text: string) => string;
	readonly scrollbarThumbStyle?: (text: string) => string;
	/**
	 * An optional pane docked to the right of the transcript (B32, ADR 0020). When
	 * `visible` returns true the transcript reflows into a narrower column beside it;
	 * otherwise the transcript keeps the full width.
	 */
	readonly pane?: {
		readonly component: Component;
		readonly visible: (viewport: { width: number; height: number }) => boolean;
	};
}

export interface ChatViewport {
	readonly root: Component;
	readonly transcript: ScrollView;
}

/** Shared fullscreen transcript and fixed input-dock layout. */
export function createChatViewport(options: ChatViewportOptions): ChatViewport {
	const transcript = new ScrollView(options.document, {
		follow: "end",
		primary: true,
		overscroll: "chain",
		scrollbar: options.scrollbar ?? "auto",
		...(options.scrollbarTrackStyle === undefined ? {} : { scrollbarTrackStyle: options.scrollbarTrackStyle }),
		...(options.scrollbarThumbStyle === undefined ? {} : { scrollbarThumbStyle: options.scrollbarThumbStyle }),
	});
	const dock = new VStack([
		{ component: options.pendingMessages, shrink: 1, minSize: 0 },
		{ component: options.status, shrink: 1, minSize: 0 },
		...(options.widgetsAbove === undefined ? [] : [{ component: options.widgetsAbove, shrink: 1, minSize: 0 }]),
		{ component: options.editor, shrink: 1, minSize: 3 },
		...(options.widgetsBelow === undefined ? [] : [{ component: options.widgetsBelow, shrink: 1, minSize: 0 }]),
		{ component: options.footer, shrink: 1, minSize: 0 },
	]);
	// With a pane, the transcript shares its row with it (HStack) and reflows to the
	// narrower width; a one-column gap separates them. The dock keeps the full width.
	const transcriptRow: Component = options.pane
		? new HStack(
				[
					{ component: transcript, basis: 0, grow: 6, shrink: 1, minSize: 24 },
					{
						component: options.pane.component,
						basis: 0,
						grow: 5,
						shrink: 1,
						minSize: 30,
						visible: options.pane.visible,
					},
				],
				{ gap: 1 },
			)
		: transcript;
	return {
		transcript,
		root: new VStack([
			{ component: transcriptRow, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]),
	};
}
