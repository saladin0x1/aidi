/**
 * The agent's plan-review pane tool (B32, ADR 0020). It opens or closes the
 * docked pane the user reviews in, and loads a plan file's sanitized content into
 * it; the transcript reflows to make room. It changes no case state and moves no
 * data off the machine: it is a view for the user in their own terminal, not a
 * channel back to the agent. Content is sanitized by renderFileLines before it is
 * shown, the same way the read-only file viewer sanitizes it.
 *
 * The permission gate decides each call first, like any tool. Outside the
 * interactive TUI there is no pane, so the tool reports that and does nothing.
 */
import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { stripTerminalSequences } from "@aidi/tui";
import { MAX_BYTES, renderFileLines } from "./file-content.ts";
import { ok, tool, type VmExtensionApi } from "./vm-tools.ts";

export const PLAN_TOOLS: ReadonlySet<string> = new Set(["plan_panel"]);

export function registerPlanTools(pi: VmExtensionApi): void {
	pi.registerTool(
		tool(
			"plan_panel",
			"Show the user a plan file in the review pane",
			"Open the docked plan-review pane in the user's terminal and show a plan file (pass file, an absolute path). The transcript reflows to make room; the user reads it, scrolls it with the wheel or PageUp/PageDown, and can type a comment back to you. Set close to hide the pane. Without file it opens the pane on whatever it last showed. It returns at once and tells you nothing new; it is a view for the user, not a reply from them.",
			{
				file: { type: "string", description: "Absolute path of the plan file to show (optional)" },
				close: { type: "boolean", description: "Hide the pane instead of showing it" },
			},
			[],
			async (params, _signal, ctx) => {
				const input = params as { file?: unknown; close?: unknown } | null;
				if (ctx.mode !== "tui") {
					return ok("There is no interactive screen, so the plan pane was not shown.", { shown: false });
				}
				if (input?.close === true) {
					ctx.ui.setPlanPane(false);
					return ok("The plan pane is hidden. The user can type /plan to open it again.", { shown: false });
				}
				if (typeof input?.file === "string" && input.file.length > 0) {
					const resolved = resolve(input.file);
					let raw: string;
					try {
						const info = await stat(resolved);
						if (!info.isFile()) throw new Error("not a regular file");
						if (info.size > MAX_BYTES) throw new Error("file is too large to show");
						raw = await readFile(resolved, "utf8");
					} catch {
						return ok(`The plan pane could not read ${input.file}.`, { shown: false });
					}
					// renderFileLines bounds size and strips control characters; it may add syntax-highlight
					// ANSI, so strip that back out to hand the pane plain markdown to render itself.
					const { lines, truncated } = renderFileLines(raw, resolved);
					const text = stripTerminalSequences(lines.join("\n"));
					ctx.ui.setPlanPane(true, { title: basename(resolved), text });
					return ok(
						`The plan pane is open showing ${basename(resolved)}${truncated ? " (truncated)" : ""}. The user can read, scroll, and comment; they can type /plan to close it.`,
						{ shown: true, file: resolved, truncated },
					);
				}
				ctx.ui.setPlanPane(true);
				return ok("The plan pane is open in the user's terminal. The user can type /plan to close it.", {
					shown: true,
				});
			},
		),
	);
}
