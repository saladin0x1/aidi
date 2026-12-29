# Background Tasks

A long command, such as hashing a disk image, can run in the background. The agent starts it, the conversation goes on, and the agent gets a **note** when it ends.

## Start one

Ask for it, for example "hash disk.img in the background". The agent calls [`xonsh`](xonsh.md) with `background: true`. The same sandbox and the same question apply; the question also says how long the command may run. Approving a normal run does not approve a background run.

Files that are not in the case yet are hashed first, and the conversation waits for that part.

- At most 4 tasks run at once.
- A task is stopped after 1 hour, or after the limit in the question (24 hours at most).
- Background runs need the interactive terminal. `--print` and `--mode json` refuse them.

## Watch and stop

A line above the input shows how many tasks and VMs are running. `/tasks` opens the panel on them, with the same keys as the [`/vms` panel](virtual-machines.md#the-vms-panel). In an open task, Tab changes between its output and its details.

The agent has `task_list`, `task_output`, and `task_stop`. They are allowed by default.

## Notes

The agent gets a note when a task ends. It also gets one when a VM it started shows a login prompt, shows none after 2 minutes, or stops by itself. A note gives the id, the result, the time, and the output size. It never includes the command, its output, or console text, because those are untrusted.

A note starts a new turn if the agent is idle, which costs a model request. Aïdi holds notes back:

- after 20 such turns since you last wrote;
- after you press Esc, or a request fails;
- when the same command has already failed twice in a row;
- for a task you stopped yourself.

You see a held note at once, and the agent gets it with your next message.

A note is not your answer to anything. Approval comes only from the permission question.

## Records

Each task has a folder `tasks/<id>/` in the case, which commands can read but not change:

- `output.log`: the output. Above 64 MiB, the middle is dropped and the file says how much.
- `task.json`: the command, times, result, and the SHA-256 of the output.

Tasks are not yet recorded as case tool runs.

## When tasks stop

Tasks belong to one conversation. Quitting, `/new`, `/resume`, `/fork`, and `/reload` stop them. Aïdi asks before `/new`, `/resume`, and `/fork`.

If Aïdi itself is killed, its tasks stop too, but their `task.json` still says `running`, with no end time. ADR 0012 records the design.
