import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_WAKES, TaskNotices } from "../src/extensions/aidi/task-notices.ts";
import { fakeExtensionApi } from "./aidi-fake-extension-api.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("wakes stop at the ceiling until the user writes, and wait while the agent works", () => {
	const { api, handlers } = fakeExtensionApi();
	const entries: object[] = [];
	api.sendMessage = vi.fn((message: object) => entries.push({ type: "custom_message", ...message }));
	const notices = new TaskNotices(api);
	let idle = true;
	const ctx = { isIdle: () => idle, ui: { notify: vi.fn() }, sessionManager: { getEntries: () => entries } };
	notices.attach(ctx as never);
	const finish = (id: string) => {
		notices.add({ id, text: `${id} finished`, failed: false, wakes: true });
		vi.advanceTimersByTime(300);
	};
	for (let i = 0; i < MAX_WAKES + 1; i++) finish(`task-${i}`);
	expect(api.sendMessage).toHaveBeenCalledTimes(MAX_WAKES);
	expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("without you"), "info");

	(handlers.get("input") as (event: object, ctx: object) => void)({ source: "interactive" }, ctx);
	idle = false;
	finish("late");
	vi.advanceTimersByTime(60_000);
	expect(api.sendMessage).toHaveBeenCalledTimes(MAX_WAKES);
	idle = true;
	vi.advanceTimersByTime(1000);
	expect(api.sendMessage).toHaveBeenCalledTimes(MAX_WAKES + 1);
	expect((entries.at(-1) as { details: { ids: string[] } }).details.ids).toEqual([`task-${MAX_WAKES}`, "late"]);
});

test("a closed conversation gets no more notes", () => {
	const { api } = fakeExtensionApi();
	api.sendMessage = vi.fn();
	const notices = new TaskNotices(api);
	notices.attach({ isIdle: () => true, ui: {}, sessionManager: { getEntries: () => [] } } as never);
	notices.add({ id: "a", text: "a", failed: false, wakes: true });
	notices.close();
	notices.add({ id: "b", text: "b", failed: false, wakes: true });
	vi.advanceTimersByTime(5000);
	expect(api.sendMessage).not.toHaveBeenCalled();
});
