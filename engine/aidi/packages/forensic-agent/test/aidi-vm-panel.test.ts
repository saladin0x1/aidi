import type { AvailableImage, GuestRecord, GuestSession, TaskRecord, TaskSession } from "@aidi/tool-adapters";
import { setKeybindings, visibleWidth } from "@aidi/tui";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { sanitizeGuestLine, VmPanel } from "../src/extensions/aidi/vm-panel.ts";

const IMAGES: AvailableImage[] = [
	{ recipe: "debian-13", release: "2", status: "not baked", diskBytes: null, sha256: null },
	{ recipe: "ubuntu-24.04", release: "20251213", status: "ready", diskBytes: 3.5 * 1024 ** 3, sha256: "ab" },
];
const record = (vm: string, state: GuestRecord["guest"]["state"]): GuestRecord => ({
	guest: { vm, state, image: "c".repeat(64), reason: null, serialLog: "/x", serialBytes: 0, serialTruncated: false },
	recipe: "ubuntu-24.04",
	startedAt: Date.now() - 42_000,
	screen: false,
	spare: false,
	events: [{ at: 0, state: "creating", reason: null }],
});

const open: VmPanel[] = [];
beforeEach(() => setKeybindings(new KeybindingsManager()));
afterEach(() => {
	for (const panel of open.splice(0)) panel.dispose();
});

const task = (id: string, change: Partial<TaskRecord> = {}): TaskRecord => ({
	id,
	command: "shasum -a 256 \x1b[31mimage.dd",
	state: "running",
	exitCode: null,
	reason: null,
	stoppedBy: null,
	startedAt: Date.now() - 61_000,
	endedAt: null,
	limitMs: 3_600_000,
	outputPath: "/x",
	outputBytes: 12,
	droppedBytes: 0,
	...change,
});

async function setup(records: GuestRecord[] = [], refusal?: string, taskRecords: TaskRecord[] = []) {
	const tasks = {
		list: () => taskRecords,
		running: () => taskRecords.filter(({ endedAt }) => endedAt === null),
		subscribe: () => () => {},
		output: async () => ({ text: "hashing\n", nextOffset: 8, more: false }),
		stop: vi.fn(async () => {}),
	};
	const guests = {
		images: async () => IMAGES,
		findOrphans: async () => {},
		list: () => records,
		subscribe: () => () => {},
		tail: async () => ({ text: "one\n\x1b]0;evil\x07aidi login: \n", bytes: 47 }),
		start: vi.fn(async () => {
			records.push(record("vm-new", "booting"));
			return records.at(-1)!.guest;
		}),
		destroy: vi.fn(async () => {}),
	};
	const authorize = vi.fn((_tool: string, _resource: string) => refusal);
	const close = vi.fn();
	const panel = new VmPanel({
		guests: guests as unknown as GuestSession,
		tasks: tasks as unknown as TaskSession,
		theme: { fg: (_token, text) => text, bold: (text) => text },
		keys: { matches: (data, id) => data === id },
		authorize,
		requestRender: () => {},
		close,
	});
	open.push(panel);
	panel.focused = true;
	await panel.load();
	return { panel, guests, tasks, authorize, close, text: () => panel.render(70).join("\n") };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("lists the real images and guests inside an even frame", async () => {
	const { panel, text } = await setup([record("vm-1", "running")]);
	expect(text()).toMatch(/ubuntu-24\.04 +ready +20251213 · 3\.5 GiB/);
	expect(text()).toMatch(/debian-13 +not baked/);
	expect(text()).toMatch(/vm-1 +running +ubuntu-24\.04 +00:4\d/);
	for (const width of [30, 70]) for (const line of panel.render(width)) expect(visibleWidth(line)).toBe(width);
});

test("starting a VM takes a confirmation, is authorized, and opens it", async () => {
	const { panel, guests, authorize, text } = await setup();
	expect(text()).toContain("pick an image and press Enter");
	panel.handleInput("tui.select.confirm");
	expect(text()).toContain("aidi vm image bake debian-13");
	panel.handleInput("tui.select.down");
	panel.handleInput("tui.select.confirm");
	expect(text()).toContain("Start a new VM from ubuntu-24.04?");
	panel.handleInput("tui.select.cancel");
	expect(guests.start).not.toHaveBeenCalled();
	panel.handleInput("tui.select.confirm");
	panel.handleInput("tui.select.confirm");
	await settle();
	expect(authorize).toHaveBeenCalledWith("vm_start", "ubuntu-24.04");
	expect(text()).toContain("vm-new · Overview");
});

test("a deny rule stops the user's action too", async () => {
	const { panel, guests, text } = await setup([record("vm-1", "running")], "blocked by rule");
	panel.show("vm-1");
	panel.handleInput("app.panel.stop");
	expect(text()).toContain("Stop vm-1 and delete it?");
	panel.handleInput("tui.select.confirm");
	expect(guests.destroy).not.toHaveBeenCalled();
	expect(text()).toContain("blocked by rule");
});

test("shows console text as plain lines, and returns to the list when the guest is gone", async () => {
	const records = [record("vm-1", "running")];
	const { panel, text, close } = await setup(records);
	panel.show("vm-1");
	await settle();
	panel.handleInput("tui.input.tab");
	expect(text()).toContain("aidi login:");
	expect(text()).not.toContain("\x1b");
	records.pop();
	expect(text()).toContain("Virtual machines");
	panel.handleInput("tui.select.cancel");
	expect(close).toHaveBeenCalledOnce();
});

test("/tasks lists tasks newest first beside the guests, shows output, and stops one after asking", async () => {
	const failed = task("task-old", { state: "exited", exitCode: 1, endedAt: Date.now() });
	const { panel, tasks, authorize, text } = await setup([record("vm-1", "running")], undefined, [
		failed,
		task("task-new"),
	]);
	panel.show(undefined, "tasks");
	expect(text()).toMatch(/Tasks .* 1 running/);
	expect(text()).toMatch(
		/task-new +running +shasum -a 256 image\.dd +01:0\d[\s\S]*task-old +exit 1[\s\S]*vm-1 +running/,
	);
	expect(text()).not.toContain("Available images");
	for (const width of [30, 70]) for (const line of panel.render(width)) expect(visibleWidth(line)).toBe(width);
	panel.handleInput("tui.select.confirm");
	await settle();
	expect(text()).toMatch(/task-new · Output[\s\S]*hashing/);
	panel.handleInput("tui.input.tab");
	expect(text()).toMatch(/01:0\d of 1:00:00 allowed/);
	panel.handleInput("app.panel.stop");
	expect(text()).toContain("Stop task-new?");
	panel.handleInput("tui.select.confirm");
	expect(authorize).toHaveBeenCalledWith("task_stop", "task-new");
	expect(tasks.stop).toHaveBeenCalledWith("task-new", "user");
	panel.handleInput("tui.select.cancel");
	panel.handleInput("tui.select.down");
	panel.handleInput("app.panel.stop");
	expect(text()).toContain("task-old has already ended");
});

test("guest text is stripped and bounded", () => {
	expect(sanitizeGuestLine("\x1b[31mhostile\x1b[0m\x1b]52;c;clipboard\x07\nnext\tline", 120)).toBe(
		"hostile next line",
	);
	expect(sanitizeGuestLine("0123456789abcdef", 10)).toBe("012345678…");
});

test("q closes the panel from any view, and an unfocused panel says how to hide it", async () => {
	const { panel, close, text } = await setup([record("vm-1", "running")]);
	panel.show("vm-1");
	expect(text()).toContain("q Close");
	panel.handleInput("app.panel.close");
	expect(close).toHaveBeenCalledOnce();
	expect(text()).toMatch(/^┏/);
	panel.focused = false;
	expect(text()).toMatch(/^╭/);
	expect(text()).toContain("/vms close Hide it");
});

test("shows the keys the user chose", async () => {
	setKeybindings(new KeybindingsManager({ "app.panel.stop": "ctrl+k" }));
	const { text } = await setup([record("vm-1", "running")]);
	expect(text()).toContain("ctrl+k Stop VM");
	expect(text()).toContain("Esc or q Close");
});
