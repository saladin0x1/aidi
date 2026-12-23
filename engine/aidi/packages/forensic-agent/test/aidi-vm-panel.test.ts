import type { AvailableImage, GuestRecord, GuestSession } from "@aidi/tool-adapters";
import { visibleWidth } from "@aidi/tui";
import { afterEach, expect, test, vi } from "vitest";
import { sanitizeGuestLine, VmPanel } from "../src/extensions/aidi/vm-panel.ts";

const IMAGES: AvailableImage[] = [
	{ recipe: "debian-13", release: "2", status: "not baked", diskBytes: null, sha256: null },
	{ recipe: "ubuntu-24.04", release: "20251213", status: "ready", diskBytes: 3.5 * 1024 ** 3, sha256: "ab" },
];
const record = (vm: string, state: GuestRecord["guest"]["state"]): GuestRecord => ({
	guest: { vm, state, image: "c".repeat(64), reason: null, serialLog: "/x", serialBytes: 0, serialTruncated: false },
	recipe: "ubuntu-24.04",
	startedAt: Date.now() - 42_000,
	events: [{ at: 0, state: "creating", reason: null }],
});

const open: VmPanel[] = [];
afterEach(() => {
	for (const panel of open.splice(0)) panel.dispose();
});

async function setup(records: GuestRecord[] = [], refusal?: string) {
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
		theme: { fg: (_token, text) => text, bold: (text) => text },
		keys: { matches: (data, id) => data === id },
		authorize,
		requestRender: () => {},
		close,
	});
	open.push(panel);
	panel.focused = true;
	await panel.load();
	return { panel, guests, authorize, close, text: () => panel.render(70).join("\n") };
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
	panel.handleInput("x");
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
	panel.handleInput("q");
	expect(close).toHaveBeenCalledOnce();
	expect(text()).toMatch(/^┏/);
	panel.focused = false;
	expect(text()).toMatch(/^╭/);
	expect(text()).toContain("/vms close Hide it");
});
