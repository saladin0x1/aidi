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
			"Show the user a plan or document in the docked review pane for inline comment",
			"Open the docked plan-review pane beside the conversation and show a file in it, rendered as styled, word-wrapped markdown (pass file: an absolute path). Use it after you write or update a plan, checklist, or design note (for example docs/plan.md) so the user can read it next to the chat and steer before you act on it. The transcript reflows to make room; the user scrolls with the mouse wheel or PageUp/PageDown, focuses the pane to type a comment, and that comment arrives back as an ordinary user message, so watch for it. Call again with a new file to swap what it shows, or without file to reopen the last one; set close to hide the pane. The tool reads one local file only: it sanitizes the text, changes no case state, moves no data off the machine, and returns immediately without waiting for the user, so it is a view for them, not a reply from them. Outside the interactive terminal there is no pane and the call does nothing.",
			{
				file: {
					type: "string",
					description:
						"Absolute path of the file to show, typically a plan or notes file you just wrote. Optional: omit to reopen whatever the pane last showed.",
				},
				close: {
					type: "boolean",
					description: "Hide the pane instead of showing it; the file and the conversation are left untouched.",
				},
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
