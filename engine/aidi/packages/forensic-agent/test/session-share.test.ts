import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const childProcessMocks = vi.hoisted(() => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(() => ({ status: 0 })),
}));

vi.mock("node:child_process", () => childProcessMocks);

import { shareSession } from "../src/modes/interactive/session-share.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("shareSession", () => {
	beforeAll(() => initTheme("dark"));
	beforeEach(() => vi.clearAllMocks());

	it("keeps concurrent session exports isolated", async () => {
		const uploads: string[] = [];
		childProcessMocks.spawn.mockImplementation((_command, args: string[]) => {
			uploads.push(readFileSync(args.at(-1)!, "utf8"));
			const child = Object.assign(new EventEmitter(), {
				stdout: new PassThrough(),
				stderr: new PassThrough(),
				kill: vi.fn(),
			});
			queueMicrotask(() => {
				child.stdout.end(`https://gist.github.com/test/${uploads.length}\n`);
				child.stderr.end();
				child.emit("close", 0);
			});
			return child;
		});

		const aWritten = deferred();
		const bWritten = deferred();
		const releaseB = deferred();
		const errors: string[] = [];
		const context = (name: "A" | "B") => ({
			session: {
				sessionManager: {
					getSessionId: () => name,
					getCwd: () => "/tmp",
					getBranch: () => [],
				},
				state: { systemPrompt: name, tools: [] },
				exportToHtml: async (filePath: string) => {
					writeFileSync(filePath, name);
					if (name === "A") {
						aWritten.resolve();
						await bWritten.promise;
					} else {
						bWritten.resolve();
						await releaseB.promise;
					}
				},
			},
			ui: { setFocus() {}, requestRender() {} },
			editorContainer: { clear() {}, addChild() {} },
			editor: {},
			showStatus() {},
			showError(message: string) {
				errors.push(message);
			},
		});

		const shareA = shareSession(context("A") as never);
		await aWritten.promise;
		const shareB = shareSession(context("B") as never);
		await bWritten.promise;
		await shareA;
		releaseB.resolve();
		await shareB;

		expect(uploads).toEqual(["A", "B"]);
		expect(errors).toEqual([]);
	});

	function mockGistCreate(gistUrl: string): void {
		childProcessMocks.spawn.mockImplementation((_command, args: string[]) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new PassThrough(),
				stderr: new PassThrough(),
				kill: vi.fn(),
			});
			queueMicrotask(() => {
				child.stdout.end(`${gistUrl}\n`);
				child.stderr.end();
				child.emit("close", 0);
			});
			expect(readFileSync(args.at(-1)!, "utf8")).toBe("html");
			return child;
		});
	}

	function gistShareContext(statuses: string[]) {
		return {
			session: {
				sessionManager: { getSessionId: () => "gist", getCwd: () => "/tmp", getBranch: () => [] },
				state: { systemPrompt: "", tools: [] },
				exportToHtml: async (filePath: string) => writeFileSync(filePath, "html"),
			},
			ui: { setFocus() {}, requestRender() {} },
			editorContainer: { clear() {}, addChild() {} },
			editor: {},
			showStatus: (message: string) => statuses.push(message),
			showError: vi.fn(),
		};
	}

	it("shares the HTML export through a private gist and links only the gist without a viewer", async () => {
		vi.stubEnv("AIDI_SHARE_VIEWER_URL", "");
		mockGistCreate("https://gist.github.com/test/private-gist");
		const statuses: string[] = [];

		await shareSession(gistShareContext(statuses) as never);

		expect(childProcessMocks.spawn).toHaveBeenCalledWith("gh", [
			"gist",
			"create",
			"--public=false",
			expect.any(String),
		]);
		expect(statuses).toHaveLength(1);
		expect(statuses[0]).toContain("Gist: ");
		expect(statuses[0]).toContain("https://gist.github.com/test/private-gist");
		expect(statuses[0]).not.toContain("Share URL:");
		expect(statuses[0]).not.toContain("pi.dev");
	});

	it("links the configured share viewer when AIDI_SHARE_VIEWER_URL is set", async () => {
		vi.stubEnv("AIDI_SHARE_VIEWER_URL", "https://viewer.example.test/session/");
		mockGistCreate("https://gist.github.com/test/viewer-gist");
		const statuses: string[] = [];

		await shareSession(gistShareContext(statuses) as never);

		expect(statuses).toHaveLength(1);
		expect(statuses[0]).toContain("Share URL: ");
		expect(statuses[0]).toContain("https://viewer.example.test/session/#viewer-gist");
		expect(statuses[0]).toContain("https://gist.github.com/test/viewer-gist");
	});

	// #10585: /share runs from the editor's submit handler, so a full or unwritable temp dir must not throw.
	it("reports a temp dir it cannot write to", async () => {
		const missing = join(tmpdir(), `pi-share-missing-${process.pid}`, "tmp");
		for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, missing);
		const errors: string[] = [];

		await shareSession({
			session: {},
			ui: {},
			editorContainer: {},
			editor: {},
			showStatus: vi.fn(),
			showError: (message: string) => errors.push(message),
		} as never);

		expect(errors).toEqual([expect.stringMatching(/^Failed to export session: ENOENT/)]);
		expect(childProcessMocks.spawn).not.toHaveBeenCalled();
	});
});
