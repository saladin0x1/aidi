# Mistral Vibe: how a mature agent harness runs tools, processes, and subagents

> Research note for Aïdi. Last reviewed 2026-12-12.
>
> Scope: how Mistral Vibe structures its agent loop, foreground and
> background processes, tool dispatch, subagents, hooks, approvals,
> checkpoints, and its client and server split; what `aidi-vmd` and the
> harness should borrow, and what they must do differently. Feeds ADR 0006
> (decisions 2, 14, and 15).
>
> Method: a reading of the source installed on this Mac, not the web:
> `mistral-vibe` 3.2.3 and `mistralai-vibe-harness` 0.1.40, both Apache-2.0,
> under `~/.local/share/uv/tools/mistral-vibe/` (packages `vibe/` and
> `mistralai_vibe_local_harness/`). Four parallel read-only passes (hooks and
> plugins; processes; subagents and tools; approvals, checkpoints, and
> worktrees) plus a direct reading of the app server's transport, each
> spot-checked against the code. Vibe was not run, its configuration directory
> was not opened, and nothing was downloaded. The Rust core ships compiled
> (`_native.abi3.so`); text quoted from it was read with `strings` and has no
> line numbers.

Source tags: **[src]** read in the installed source (paths are relative to
the `site-packages` directory), **[native]** strings in the compiled core,
**[inference]** reasoning, not read.

## Executive conclusion

1. **A decider and a doer.** A Rust state machine (the Core) decides what
   happens next and emits actions (model call, hook, tool call, file write);
   a Python runtime executes them and returns events. Before each action the
   runtime journals an intent, after it the result. Crash recovery, idempotent
   retries, and explicit "cannot confirm" states all follow from this split
   [src].
2. **Foreground and background are two tools, not one mode.** A blocking
   shell call with a hard timeout, and a `process.*` family whose `start`
   returns at once. Background output lives on disk and is read by byte
   cursor; the model is told only when a process ends, never what it printed
   [src].
3. **Subagents are background children with durable, ordered results.** A
   spawn returns at once; results arrive as notifications with correlation
   ids; one `wait` tool sleeps until any input arrives. Children get the
   stricter of the parent's and their profile's permissions [src].
4. **Hooks may refuse or rewrite, never approve**, and run before the
   permission gate so the gate judges the final arguments [src].
5. **There is no OS sandbox.** "Sandbox" in Vibe means a remote execution
   environment behind an adapter. Isolation in Aïdi comes from VMs, which is
   stronger; Vibe's value to Aïdi is its orchestration and recovery design,
   not its containment [src].

For `aidi-vmd`, the design maps almost one to one: a VM is to vmd what a
background process is to Vibe's process manager, and several guests driven in
parallel resemble Vibe's subagents.

## 1. Architecture

- The Core takes an event and returns a transition whose directives
  (`dispatch`, `keep`, `refresh`) name actions
  (`mistralai_vibe_local_harness/protocol.py:1725-1749`). The loop is not a
  Python `while` over model turns but `_drive`, which runs in-flight actions
  until none are pending (`mistralai_vibe_local_harness/vibe/_runtime.py:4055-4131`)
  [src].
- `_resolve_action` records a write-ahead "action intent" under a lock, runs
  the action outside it, persists the result, and applies it to the Core
  (`_runtime.py:4498-4807`). Events carry recorded time and random seed, so a
  crashed turn resumes where it stopped [src].
- The terminal UI is a client. The agent runs in an app server that speaks
  newline-delimited JSON-RPC in process, over stdio, or as a shared server on
  a local socket (`vibe/app_server/_connection_protocol.py:43`) [src].
- The tool classes under `vibe/core/tools/` hold schemas, descriptions, and
  permission logic only; none executes anything in 3.2.3 [src].

## 2. Foreground and background processes

| | Foreground (`file_system.bash`) | Background (`process.*`) |
| --- | --- | --- |
| Start | `[shell, "-c", command]`, new session, empty stdin pipe | Pseudo-terminal, exec trampoline with a close-on-exec status pipe that reports the failing stage |
| Time | Default 120 s, maximum 300 s | Runs until it ends or is stopped |
| Output | 512 KiB per stream, first and last 256 KiB kept | Every byte on disk: 8 segments of 8 MiB per process, 500 MiB across sessions |
| Reading | Returned with the result | `process.output {cursor, waitMs <= 30000, maxBytes <= 64000, from}` with `hasMore` and `truncatedBefore` |
| Stop | SIGKILL to the process group, even after success | SIGTERM to the group and to escaped descendants, 2 s grace, SIGKILL, 2 s; reports whether anything survived |

Sources: `vibe/_shell_tools.py:40-46, 369-379`, `vibe/_sandbox_helper.py:80-84,
2265-2367, 2623-2665, 3015-3134`, `vibe/_processes/_posix.py:156-304`,
`vibe/_processes/_output.py:18-21`, `vibe/_processes/_manager.py:32, 594-639`
under `mistralai_vibe_local_harness/` [src].

- **States:** `running | completed | failed | stopped | orphaned`
  (`_manager.py:35`). `orphaned` means the stop could not be confirmed, or a
  restart lost the manager that owned the process [src].
- **Idempotency:** the process id is derived from session, action, and call
  ids (`_process_actions.py:229-240`); each operation keeps a receipt keyed by
  operation id and the SHA-256 of the request, so a replay returns the same
  receipt and a different request under the same id is a conflict
  (`_manager.py:381-421`). A "dispatched" record is journaled before the side
  effect, so recovery can tell "never started" from "may have started"
  (`_runtime.py:5208-5412`) [src].
- **Notification:** only termination is announced, as a metadata-only note
  with a deduplicated id `background-process:{id}:terminal`
  (`_runtime.py:5563-5589, 7153-7191`). A `wait` tool blocks until new input
  arrives (`vibe/_self_tools.py:38-72`). Waking an idle agent is experimental
  and off by default (`_runtime_config.py:520-523`) [src].
- **No timeout promotion:** a foreground command that times out is killed,
  and the message tells the model to restart it with `process.start` [src].
- **Remote execution:** an adapter runs processes in an external environment
  through a process server that holds back reading once 16 MiB are unread,
  lets a new owner stop what a previous owner started, carries version
  numbers so a stale poll cannot revive a stopped process, and exits when
  idle or abandoned (`_sandbox_helper.py:2764-2777, 3197-3506`) [src].

## 3. Tools and subagents

- **Dispatch:** each dispatched action becomes its own task; tool calls of
  one turn run concurrently (`_runtime.py:4250-4323`). The model reaches most
  tools from small TypeScript programs run by `run_typescript`, which caps
  effects (128), operations (1024), and time (60 s)
  (`vibe/app_server/_runtime.py:3299-3304`), and is told to prefer
  `Promise.allSettled` for independent calls [src][native].
- **Large output:** above 4,000 tokens a result is saved to a file and the
  model sees 2,000 tokens of it (`vibe/app_server/_runtime.py:259-260`) [src].
- **Spawn:** `agents.spawn` admits the child's first turn, records a receipt,
  starts a watcher, and returns at once (`vibe/_subagents/_controller.py:1274-1332`).
  Depth is fixed at 1, with 32 live children and 32 concurrent turns by
  default (`_subagents/_models.py:555-558`); at the cap the longest-idle child
  is retired [src].
- **State machine:** a child is one of Reserved, Running, Idle,
  CreationFailed, CreationCleanupPending, TurnFailed, DeletingRunning,
  DeletingIdle, or Tombstone (`_subagents/_models.py:175-231`); closed
  children are kept in an append-only log so names stay unique [src].
- **Permissions:** each tool's mode is the stricter of the parent's and the
  profile ceiling's, and a tool absent from the ceiling is denied
  (`_subagents/_configuration.py:282-318`). The ceiling is pinned by digest;
  drift fails closed [src].
- **Results:** durable, ordered notifications with ids that embed the child
  session, with backpressure (1000 items or 1 MiB) and no wake-up for results
  of the parent's own stops (`_subagents/_notifications.py:36-75`,
  `_controller.py:1008-1101`) [src].
- **Weak points:** children share the parent's workspace and sandbox;
  interrupting the parent does not stop its children; agent-control tools
  skip the approval gate (`_runtime.py:3651-3673, 4664-4671`) [src].

## 4. Hooks and plugins

- Nine events: `pre_agent`, `pre_llm`, `post_llm`, `pre_tool`, `post_tool`,
  `post_agent`, and host events `session_start`, `session_end`,
  `notification` (`vibe/core/hooks/models.py:20-29`) [src].
- A hook is a shell command in `hooks.toml`; it receives one JSON object on
  stdin and may answer with one JSON object
  (`mistralai_vibe_local_harness/vibe/_hook_runner.py:433-467`). Only
  `"decision": "deny"` blocks; there is no approve. `pre_tool` runs before
  the permission gate, rewrites chain from hook to hook, and the first deny
  wins [src].
- Failure (non-JSON output, non-zero exit, timeout) lets the call through
  unless the hook sets `strict`, which is off by default
  (`vibe/core/hooks/models.py:81`) [src].
- Project hooks load only from trusted folders; hooks run on the host with
  the full environment, credentials included
  (`vibe/_runtime_config.py:481-488`) [src].
- Plugins bundle skills, MCP servers, hooks, and subagent profiles, run from
  a pinned read-only checkout per session, and refuse hooks written for
  another harness's protocol rather than run them with the wrong meaning
  [src].

## 5. Approvals, checkpoints, and worktrees

- **Gate order:** never-gated tools; unknown tools always ask and cannot be
  remembered; disabled tools deny; rule denies apply before auto-approve;
  then rules, then the user (`vibe/app_server/approvals/gate.py:534-591`)
  [src].
- **Fails closed:** with no one to ask the call is denied; an error leaves it
  blocked; three unanswered prompts in a row deny later ones at once
  (`gate.py:433-436, 646-681`; `vibe/app_server/_approval_timeout.py:15`)
  [src].
- **Remembering:** session grants live in memory; secret files and credential
  stores never get a "remember" choice; a grant never reaches further than
  the prompt showed (`gate.py:953, 1045-1064`) [src].
- **Smart approve:** an optional model judge for calls the rules left at
  "ask". Off by default, sees only the call and the latest request, and its
  verdict is re-checked in code; protected paths always go to the human.
  It sends the tool name and part of its reason to telemetry
  (`vibe/app_server/smart_approve/`) [src].
- **Checkpoints:** an in-memory event log of file contents per turn; rewind
  is implemented as a fork that touches files only once the fork exists
  (`vibe/core/checkpoints/`) [src].
- **Worktrees:** per session, created from a template with `clonefile(2)`
  and `CLONE_NOFOLLOW` on macOS
  (`vibe/core/git/worktree/copy_on_write/_darwin.py`); before deletion, the
  state is committed to a hidden ref, and deletion is aborted if that fails
  [src].

## 6. The shared server

Vibe's app server can run detached and serve several clients
(`vibe/app_server/_shared_server.py`, ADR 0023 in its own numbering):

1. standard streams closed, own session, SIGINT and SIGHUP ignored;
2. private environment variables read, then removed before any process
   starts;
3. a run directory that must be its own mode 0700 directory;
4. a lock file held for its whole life; a second copy exits untouched;
5. working directory moved to an empty read-only folder;
6. only then a socket bound with mode 0600.

Each connection's peer is identified by the kernel's audit token on macOS,
never by a process id that can be reused (`_peer_process.py`). Events carry
sequence numbers in a bounded replay buffer; a client resuming after event N
gets the rest, or a `stale_cursor` error and reloads full state
(`_event_replay_buffer.py`). SIGTERM or the end of standard input stops every
tool the server started (`_termination.py`) [src].

## 7. What Aïdi takes

| Vibe mechanism | In Aïdi |
| --- | --- |
| Operation receipts keyed by id and request hash; "dispatched" journaled before the side effect | Every mutating `vm.*` request carries an operation id (ADR 0006, decision 14) |
| Explicit process states with `orphaned` | VM states with `orphaned` for "cannot confirm" (decision 14) |
| Staged stop with a survival report | Guest shutdown request, grace, forced stop, overlay removal, report (decision 14) |
| Sequenced events with a bounded replay buffer and `stale_cursor` | Numbered `vm.event` notifications pushed over stdio; the panel resumes from a sequence number (decision 14) |
| `process.start` returns at once; `wait` wakes on any input; output read by cursor | `vm_start` returns at once; `vm_wait`; `vm_log` reads the serial log by cursor (decision 15) |
| Subagent caps, per-child state machine, stricter-of permissions | A cap on live guests and concurrent operations; one validated state machine per guest (decision 15) |
| Shared server: life-long lock, 0600 socket, audit-token peer check | The recipe for the later daemon mode (decision 2) |
| Hooks that may deny or rewrite but never approve, run before the gate | Not adopted now; recorded as the model for any future Aïdi hook contract |

## 8. Where Aïdi must differ

- **Fail closed for guards.** Vibe's hooks fail open by default; a forensic
  guard that crashes must block.
- **Isolation per guest.** Vibe's children share one workspace; each Aïdi
  guest gets its own overlay and run directory.
- **Cascading stop.** Stopping the session stops every guest; Vibe leaves
  children running when the parent is interrupted.
- **Push, not poll.** vmd sends events over its pipes; Vibe polls its remote
  process server about twice a second.
- **No telemetry from approval decisions,** and no model judge deciding
  approvals for evidence or sample actions.
- **Environment hygiene.** Hooks or helpers never inherit provider
  credentials.
- **Durable undo, not memory-only.** Aïdi's case store and audit log are on
  disk; Vibe's checkpoints vanish on restart.

## Not verified

- How the compiled Core validates rewritten hook arguments; the Python chain
  does not.
- How the Rust terminal UI draws background processes; only its strings were
  read.
- Behaviour at run time: nothing here was executed.

## Sources

All paths are under
`~/.local/share/uv/tools/mistral-vibe/lib/python3.14/site-packages/`:

- `mistralai_vibe_local_harness/protocol.py`, `vibe/_runtime.py`,
  `vibe/_local_actions.py`, `vibe/_session.py`, `vibe/_host.py`
- `mistralai_vibe_local_harness/vibe/_processes/` (`_manager.py`,
  `_posix.py`, `_posix_helper.py`, `_output.py`, `_sandbox.py`),
  `vibe/_sandbox_helper.py`, `vibe/_shell_tools.py`,
  `vibe/_process_actions.py`, `vibe/_self_tools.py`
- `mistralai_vibe_local_harness/vibe/_subagents/` (`_controller.py`,
  `_models.py`, `_configuration.py`, `_notifications.py`)
- `mistralai_vibe_local_harness/vibe/_hook_runner.py`, `_hook_process.py`,
  `_hook_matcher.py`, `_hook_config.py`; `vibe/core/hooks/`
- `vibe/app_server/approvals/`, `vibe/app_server/smart_approve/`,
  `vibe/core/checkpoints/`, `vibe/core/git/worktree/`,
  `vibe/core/trusted_folders.py`
- `vibe/app_server/_shared_server.py`, `_peer_process.py`,
  `_socket_transport.py`, `_event_replay_buffer.py`, `_termination.py`,
  `_connection_protocol.py`
- Package metadata: `mistral_vibe-3.2.3.dist-info/METADATA` and
  `mistralai_vibe_harness-0.1.40.dist-info/METADATA` (Apache-2.0)
