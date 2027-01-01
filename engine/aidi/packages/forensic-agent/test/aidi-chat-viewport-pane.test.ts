import type { Component } from "@aidi/tui";
import { expect, test } from "vitest";
import { createChatViewport } from "../src/modes/interactive/chat-viewport.ts";

const stub = (): Component => ({ render: () => [], invalidate: () => {} });
const base = () => ({ document: stub(), pendingMessages: stub(), status: stub(), editor: stub(), footer: stub() });

test("createChatViewport builds a root and transcript without a pane", () => {
	const vp = createChatViewport(base());
	expect(vp.root).toBeTruthy();
	expect(vp.transcript).toBeTruthy();
});

test("createChatViewport takes a docked pane (the HStack reflow path)", () => {
	const vp = createChatViewport({ ...base(), pane: { component: stub(), visible: () => true } });
	expect(vp.root).toBeTruthy();
	expect(vp.transcript).toBeTruthy();
});
