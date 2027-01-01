# ADR 0020: A docked split pane in the TUI

- Status: Accepted
- Date: 2027-01-01

## Context

B32 needs a plan-review panel that matches Claude Code: a pane docked beside the
chat where the agent posts a plan and the user reviews and comments on it before
any work runs.

A first attempt used a floating `ui.custom` overlay (since removed). Live
testing on 2027-01-01 showed the limits of that primitive:

- Overlays paint on top of the full-width transcript, occluding it and chopping
  lines mid-word; they cannot reflow the chat into a narrower column.
- Scroll input reaches an overlay only when it holds keyboard focus, which the
  overlay did not reliably take, so the viewer could not be scrolled.
- The agent could not open it: the overlay had only a user slash command with no
  tool behind it, so a plan the agent wrote could not be surfaced.

The engine has no split or reflow primitive. The fullscreen interactive layout
is `VStack([transcript ScrollView, input dock])` (`chat-viewport.ts`), rendered
at the full terminal width, with overlays floating above it. The TUI does have a
composable layout (`VStack`, `HStack`, `ScrollView`, compositing) and routes
viewport keys to a focused component that sets `capturesViewportInput`.

`AGENTS.md` allows changing `engine/aidi/` for terminal experience; a change to
the core render and layout is analyst-visible and warrants an ADR.

## Decision

Add a docked split pane to the interactive TUI.

- When a pane is active, the fullscreen layout places the transcript and the pane
  side by side in an `HStack` (`[transcript | one-column divider | pane]`). The
  transcript `ScrollView` reflows to the reduced width; the pane is a component
  with its own scroll offset.
- The pane is part of the layout, never a floating overlay.
- Opening the pane from the user's `/plan` command moves focus into it; the agent's
  tool opens it without stealing focus, so the user keeps typing. The focused pane
  receives viewport and scroll keys via the existing `capturesViewportInput` path;
  "← back" or Esc closes it and returns focus to the chat input.
- The pane is opened and closed by both the user (the `/plan` command) and the
  agent (the `plan_panel` tool, in the default loadout and default-allowed in
  policy), the way the VM panel is (ADR 0010): user actions and the agent drive the
  same pane, under the same policy and audit.
- Width is about 45% of the terminal (an `HStack` grow split), and the pane is
  shown only when the terminal is at least 80 columns wide, so the chat stays
  usable on a narrow terminal.
- The pane shows a plan file as rendered markdown (the engine's markdown component,
  the same styling as the transcript). The file is read and sanitised first
  (`renderFileLines`, kept from the removed overlay); every body line is wrapped to
  the pane width, so content reads top-to-bottom with no horizontal scroll. A
  comment line under the title sends the user's note to the agent as a message.
  Deeper review (line selection, line-anchored comments, Start and Dismiss) layers
  on in later work.

## Consequences

### Positive

- Matches Claude Code's docked, reflowing, independently scrollable panel; no
  occlusion of the chat.
- The agent can surface what it writes (a plan) for review.
- One pane mechanism for the plan today, reusable for later panel features.

### Negative

- It modifies the core Pi-derived render and layout, increasing upstream
  divergence and regression surface.
- Reflow narrows the transcript, so a very narrow terminal cannot show both.
- Focus now has three targets (chat input, transcript scroll, the pane), which
  needs clear, discoverable toggling.

## Alternatives considered

- **Floating overlay** (the first attempt): rejected. It occludes and chops the
  transcript, cannot reflow, and does not match Claude Code.
- **Full-screen review mode** (alt-screen takeover): workable and scrollable, but
  not side by side with the chat, which is the requested experience.
- **Render the plan inline in the transcript**: it scrolls away and cannot be a
  persistent, separately scrolled review surface.
- **Horizontal scroll of unwrapped lines**: tried on 2027-01-01, rejected as not
  UX-friendly for reading a plan; the pane wraps every line instead.

## Security and forensic impact

The pane is a view. Its content (evidence, guest output, or an agent-written
plan) is untrusted and is sanitised before display; the pane executes nothing. A
plan and its review comments are guidance only and never bypass tool policy, the
permission gate, or the audit log. User actions in the pane follow the same
policy and audit as the agent's tools (ADR 0003, ADR 0010). The comment line
sends the user's text to the agent through the normal message path; it opens no
new channel and bypasses no policy.
