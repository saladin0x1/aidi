# Background tasks and callbacks in agent harnesses

> Research note for Aïdi. Last reviewed 2026-12-29.
>
> Scope: how Mistral Vibe and Claude Code run long commands in the background
> and tell the agent when they end, and what users report going wrong. Feeds
> ADR 0012.
>
> Method: Vibe's public source at version 3.2.9 (commit `41cad90b`,
> Apache-2.0), Claude Code's public documentation, and public issues in
> `anthropics/claude-code`. Leaked or reverse-engineered Claude Code source was
> not used. No code was copied from either project. Neither program was run
> for this note.

Source tags: **[src]** read in Vibe's source, **[doc]** vendor documentation,
**[report]** a user's issue, which we did not reproduce, **[inference]**
reasoning.

## Executive conclusion

1. **The process is the easy part; the callback is the hard part.** Both tools
   start a command, return an id, and write output to a file. Most reports are
   about the message that says the command ended.
2. **The worst failure is about trust.** A notification that arrives in the
   user's role can be read as the user's approval.
3. **The next worst is loss.** A notification that arrives while the agent is
   working can disappear, and the agent then waits forever.
4. **Waking an agent costs money and can loop.** Vibe has explicit limits and
   keeps the feature off by default.

## 1. Mistral Vibe

- Five tools start, read, write to, list, and stop processes. [src]
- `vibe/app_server/_process_wake.py` decides whether an ended process may start
  a turn, and `_wake_entry.py` delivers it. [src]
- `wake_on_process_end` is off by default. Its description covers idle local
  sessions of Vibe Desktop (`vibe/core/config/vibe_schema.py`). [src]
- Limits: 20 wake turns since the user last wrote
  (`vibe/core/subscriptions/guards.py`), no wake for a command that already
  failed twice in a row, and none after the user stopped a turn. [src]
- What is held back is shown to the user with the reason. [src]
- One turn carries at most 20 events. [src]
- The turn starts first and delivery is recorded afterwards, so a crash
  between the two repeats a message instead of losing it. [src] [inference]
- The message names the command (first line, 120 characters), the result, and
  the exit code, but not the output. [src]

## 2. Claude Code

- A shell command can be started with `run_in_background`; the agent continues
  and the user lists and stops tasks with `/tasks`. [doc]
- Ctrl+B moves a running command to the background. [doc]
- A background command gets 30 minutes by default and 2 hours at most. A task
  is stopped when its output passes 5 GB. [doc]
- Background tasks are cleaned up when Claude Code exits. [doc]

## 3. What users report

| Problem | Reports | Aïdi's answer (ADR 0012) |
|---|---|---|
| A notification is taken for the user's consent | #44778, #36690, #39027 | Approval exists only in the permission question; each note says the user did not write it |
| A notification is lost while the agent works | #88545, #87675, #20754 | A note leaves Aïdi's list only when the session contains it |
| "Completed" hides a failure, or the task is still waiting | #63649, #92952 | The note gives the state and the exit code |
| Notifications reach another conversation | #48112, #110924 | Tasks belong to one conversation and end with it |
| Each wake costs a full turn | #92283 | Tasks that end together share a wake; at most 20 wakes; none for a task the user stopped |
| The agent keeps checking instead of waiting | #89357 | The start message says a note will come |

All numbers are issues in `anthropics/claude-code`. [report]

## 4. Where Aïdi differs

- **No command and no output in the note.** #63649 asks for the end of the
  output. In Aïdi that text can come from hostile evidence, and the engine
  sends notes in the user's role, so the note gives only facts Aïdi wrote.
- **No automatic move to the background.** The user approved a run with a
  given time limit.
- **Output has a fixed bound.** The file keeps the start and the end, says what
  was dropped, and is hashed.
- **On by default, unlike Vibe's.** The limits are the same size, and every
  background command was approved by the user. [inference]

## Not established

- Whether the reported problems still exist in current versions.
- How often a model treats a note as consent despite the wording. Aïdi does
  not rely on the wording.
