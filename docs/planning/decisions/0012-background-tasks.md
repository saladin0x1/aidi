# ADR 0012: Background tasks and how they report back

- Status: Accepted
- Date: 2026-12-29
- Extends: ADR 0004 (the xonsh tool), ADR 0006 decision 15 (long operations
  return at once), ADR 0010 (engine features and the panel)
- Note: 0011 is reserved for the WinDbg tool (backlog B18)

## Context

A xonsh call blocked the conversation until it ended and was killed after ten
minutes at most. Hashing a large disk image or searching a memory image takes
longer, and the user could do nothing meanwhile. A booting guest had a similar
problem: the agent had to keep reading its console to learn that it was up.

Other harnesses solve this with a callback: the tool returns at once, and a
note reaches the agent when the work ends. `docs/research/background-tasks.md`
compares Mistral Vibe's source with user reports about Claude Code. The
reports show that the callback, not the process, is the hard part: notes were
lost, read as success after a failure, delivered to another conversation, and
taken for the user's own answer.

Aïdi's engine has two of these weaknesses. It sends every message that is not
the model's own as a user message, and pressing Esc clears its message queue.

## Decision

1. **`xonsh` can run in the background.** `background: true` returns a task id
   at once. Everything else is unchanged: the same parse, permission question,
   and Seatbelt profile (ADR 0004). The question says that the command keeps
   running and for how long. An approval for a foreground run does not cover a
   background run.
2. **Bounds.** At most four tasks run at once; a fifth is refused, not queued.
   A task is killed after one hour unless the call sets another limit, at most
   24 hours. Its output file keeps the first 64 MiB and the last 64 KiB and
   says how much was dropped between them.
3. **Records.** Each task has a folder `<case>/tasks/<id>/` with `output.log`
   and `task.json` (command, xonsh version, times, state, exit code, and the
   SHA-256 of the output). The sandbox can read this folder but not write it,
   so a command cannot change its own record. It is not yet a tool run in the
   case store (backlog B6).
4. **Lifetime.** Tasks belong to one conversation. Quitting, `/new`,
   `/resume`, `/fork`, and `/reload` stop them, and Aïdi asks first before
   `/new`, `/resume`, and `/fork`. If Aïdi is killed, the run's watcher notices
   and stops everything the task started (ADR 0004). Nothing is left to
   write the end of the record then, so it still says `running` with no end
   time. Readers must take that as "end not recorded".
5. **The note.** When a task ends, or a guest the agent started shows a login
   prompt or stops by itself, the agent gets a note. The note contains only
   facts Aïdi wrote: an id, a state, an exit code, and times. It never
   contains the command, its output, or console text, because the engine
   delivers it as a user message and that text may be hostile. The agent reads
   output with `task_output`, whose result is marked as untrusted.
6. **A note is not the user.** Each note says that the user did not write it
   and that it answers no question. This wording is a mitigation. The control
   is that approval exists only in the permission prompt; no chat text,
   whoever wrote it, approves a tool call.
7. **Delivery is confirmed by the conversation.** Notes wait in Aïdi's own
   list, not in the engine's queue. A note leaves the list only when the
   session contains it. While the agent works, notes are added after its
   current step. When it is idle, a note starts a new turn (a *wake*).
8. **Brakes on waking.** Aïdi does not wake the agent more than 20 times since
   the user last wrote, after the user pressed Esc or a request failed, for a
   command that has already failed twice in a row, or for a task the user
   stopped. A held note is shown to the user and goes with their next message.
   Tasks that end together share one wake.
9. **Tools.** `task_list`, `task_output`, and `task_stop` are allowed by
   default: they observe, or end work this conversation started. Without an
   interactive user (`--print`, `--mode json`) background runs are refused,
   because the session would end before they do.
10. **One panel.** `/tasks` opens the existing panel on tasks and guests;
    `/vms` still opens it on images and guests. A line above the input shows
    how many run. Stopping a task there asks, obeys deny rules, and is
    recorded like every other panel action.
11. **Where it lives.** Running and recording tasks is in
    `packages/tool-adapters` (`task-session.ts`), usable without a model.
    Notes, brakes, tools, and the panel are in the engine's `aidi` folder.

## Consequences

- The conversation continues while long work runs.
- A wake costs a model request that the user did not ask for at that moment.
  The brakes bound this but do not remove it.
- `<case>/tasks/` is new. It lives with the rest of the case (ADR 0009).
- Subagents can later report back the same way.
- Everything a task started is stopped with it, also what left its process
  group (ADR 0004, amended 2026-12-29). If something cannot be stopped, the
  task is reported as failed, with the reason.

## Alternatives considered

- **Polling.** Rejected: it spends a model request on every check.
- **The engine's message queue.** Rejected: Esc clears it, which loses notes.
- **Output lines inside the note.** Convenient, and users of other tools ask
  for it. Rejected: it would put untrusted output in a user message. The exit
  code in the note already prevents reading a failure as a success.
- **Moving a slow foreground command to the background by itself.** Deferred:
  the user approved a run with a different time limit.
- **Keeping tasks alive after Aïdi quits.** Deferred: it needs a daemon and a
  recovery protocol, as ADR 0006 decision 2 describes for guests.

## Security and forensic impact

Tasks add no new capability to a command, only time. The new risks are
attention and trust: work continues while the user looks elsewhere, and a
program can speak in the conversation. Bounded time, a visible count, recorded
output, notes without untrusted text, and approvals that ignore chat text
address them. Bounded growth of the output file protects the case disk.
