# Backlog

Work that is decided or known but deliberately deferred. Each item says why
it exists, where it came from, and what "done" means. Add an item when a task
is postponed; move it to the done list with the commit that closes it.

Last updated 2026-12-29.

## Open

### B3. `aidi-vmd` milestones M3 to M8

- **Vision:** the agent gets its own disposable machine when it needs one.
  It asks, the user approves, a fresh guest boots from a recipe on any
  supported Mac, the agent works inside it through narrow tools, and nothing
  is left afterwards. It relies on no Lima, Docker, or other VM manager.
- **Works now:** listing images, and booting, watching, and destroying an
  Ubuntu guest, from the agent, the `/vms` panel, and `aidi vm boot-check`.
- **Next:** M3, the Go guest agent over vsock, then M4, collectors and file
  streaming. Until then the agent can only watch a guest boot.
- **Source:** `apps/vmd/README.md` (roadmap and known gaps), ADR 0006.

### B4. Windows lab guest decisions

- **Source:** `docs/research/windows-lab-guests.md` section 10.
- **Open:** approval of one recorded online activation per bake (needs an
  ADR); the edition (Enterprise 26H2 by majority, IoT LTSC 2024 as fallback);
  reading the licence inside the ISO; research into a paid licence path;
  approval of downloads (Windows ISO, virtio-win, possibly `swtpm`, Go
  1.27.5).
- **Blocks:** M6.

### B5. Warm-restore validation test

- **Source:** `docs/research/windows-lab-guests.md` section 6; the user said
  "not yet" on 2026-12-11.
- **Done when:** repeated restores (for example 100) of one saved state run
  on this Mac, counting failures, blue screens, and restore time.
- **Blocks:** M8.

### B6. Record xonsh, task, and VM runs as case tool runs

- **Why:** `AGENTS.md` requires every material tool run in the case audit;
  xonsh and `vm_*` runs reach the permission audit but are not recorded as
  case tool runs. A destroyed guest also takes its console log with it.
  Background tasks have a `task.json` in the case, but it is not a tool run
  either, and it still says `running` if Aïdi was killed.
- **Source:** ADR 0004 follow-up, ADR 0012 decision 3.

### B7. Finish the Pi identity sweep (steps 3 to 6)

- **Source:** 2026-12-12 audit of the engine for Pi branding. The user chose
  to do steps 1 and 2 now (remove Radius and all pi.dev contact; stop
  introducing Aïdi as "pi" to providers, MCP servers, and child processes)
  and to defer the rest.
- **Open:**
  3. rename `PI_*` environment variables to `AIDI_*` (Aïdi currently reads
     variables a user set for Pi, such as `PI_CACHE_RETENTION` and
     `PI_TRUE_COLOR`, and exports `PI_SESSION_ID` and others to its shell),
     temporary and log files from `pi-*` to `aidi-*`, and saved session
     identifiers (`pi.virtual-model-state`, `pi-virtual`) with read support
     for older sessions;
  4. fix visible text: `aidi auth --help` prints `pi auth ...` and says
     credentials are in `~/.pi/agent/auth.json`; about 25 messages name
     commands Aïdi lacks (`pi config`, `pi install`, `pi update`); the login
     page shows Pi's logo; schema descriptions say Pi;
  5. re-check that every line of the system prompt's Pi lineage block is
     true;
  6. decide whether to rename the extension API parameter `pi` (safe) and
     remove the `@mariozechner/pi-*` import aliases, the `"pi"` package.json
     manifest key, and the old theme symbol (these break old extensions);
     rebuild the engine bundle and re-check every help screen.
- **Done when:** a search of the engine source finds Pi only in attribution,
  upstream references, and the system prompt's lineage block.

### B8. Bring the engine test suite back to green

- **Why:** the engine's own suite had not been run since the import; its
  system-prompt tests still expected upstream Pi's prompt (fixed
  2026-12-12), and others may be stale.
- **Done when:** `npm test` in `engine/aidi/` passes, and the root checks run
  it.

### B9. Structured error recoverability in the vmd client

- **Why:** `AGENTS.md` asks for errors with stage, code, message,
  recoverability, and source context; `VmdError` has no explicit recoverable
  flag.

### B10. Audit records for `aidi vm` operations

- **Why:** `aidi vm capabilities` writes no audit record, which is fine for a
  read-only report; every operation that starts or changes a guest must be a
  recorded tool run (ADR 0006 decision 8).
- **Due:** with M2.

### B11. Name the clock-set operation in ADR 0006

- **Why:** warm restores need the host to set the guest clock and record the
  offset (decision 7), but the guest agent's command list does not name that
  operation.

### B12. Fuzz the protocol parsers

- **Why:** ADR 0006 requires fuzzing for the helper's JSON-RPC reader and the
  guest frame parser, the two parsers that face untrusted input.

### B13. Later options recorded in decisions

- `aidi-vmd` daemon mode with the shared-server recipe (ADR 0006 decision 2).
- An exported, portable case (ADR 0009 consequences).
- Moving a running foreground command to the background, and tasks that
  survive Aïdi quitting (ADR 0012, alternatives).

### B14. Aïdi's own OAuth logins

- **Decided 2026-12-16:** logins that need a client registered for Aïdi, or
  that present Aïdi as another product, are off. Anthropic takes API keys
  only, and Claude subscription tokens are refused, because that path worked
  only by presenting as Claude Code (its user agent, app header, and tool
  names). GitHub Copilot (presented as VS Code), Meta (Muse's CLI client),
  Kimi (Kimi CLI client), xAI (Grok CLI client), and OpenAI Codex (Codex CLI
  client) are deferred providers (B15). OpenAI's agent login and OpenRouter's
  login stay, because they register or name the calling app as Aïdi.
- **Open:** whether to register Aïdi's own OAuth applications with providers
  that support it, so subscription logins can return under Aïdi's name.
- **Where:** `OAUTH_LOGIN_PROVIDERS` in
  `engine/aidi/packages/forensic-agent/src/core/provider-availability.ts`.

### B15. Review deferred providers before enabling them

- **Why:** the engine inherited about 40 providers from Pi. Aïdi enables six
  (Anthropic, DeepSeek, Mistral, OpenAI, OpenRouter, Z.AI) by API key; the rest stay in the
  code but are not registered, and naming one explains that it is deferred.
- **Source:** user decision, 2026-12-16.
- **Done when, per provider:** its login uses Aïdi's own identity or a plain
  API key; it sends nothing to a third party beyond the provider; its model
  data loads offline; it has a test; then it is added to
  `ENABLED_BUILTIN_PROVIDERS` in
  `engine/aidi/packages/forensic-agent/src/core/provider-availability.ts`.
- **Note:** OpenAI Codex sends `originator: aidi`; whether OpenAI accepts an
  unknown originator is untested. If it does not, Codex subscription login
  stays off rather than borrowing Pi's name.

### B16. Move the Ubuntu recipe to a current release

- **Source:** the user chose the copy in Lima's cache (release 20251213) as
  the first golden image and deferred signature checks, 2026-12-23.
- **Problem:** Ubuntu retired that release, so a Mac without a local copy
  cannot bake it, and there is no arm64 source.
- **Next:** pin a current release for both architectures, with hashes compared
  with the publisher's signed `SHA256SUMS`; decide whether a bake should check
  signatures itself.

### B17. Fix the 2026-12-16 review findings

- **Source:** the cloud review of `447639c..7a2aa2e`; fixes proposed, not yet
  approved by the user.
- **Open:**
  1. **fixed 2026-12-29:** `ANTHROPIC_OAUTH_TOKEN` was read before
     `ANTHROPIC_API_KEY`, so with both set every Anthropic request failed;
  2. a stored Anthropic subscription login hides `ANTHROPIC_API_KEY`;
  3. the interactive warning says subscription tokens work, but they are
     refused;
  4. an MCP entry with `clientRegistration: "cimd"` passes validation and
     fails only during sign-in, after stored tokens are deleted;
  5. unreachable code that presents requests as Claude Code is still there;
  6. a `models.json` override for a deferred provider creates an empty one.

### B18. WinDbg as a native tool

- **Source:** user request; `docs/research/windbg-native-tool.md`.
- **Next:** ADR 0011. The user still has to choose the backend (Microsoft's
  MCP proxy or a cdb-driven server), who answers the prompt-injection checks,
  and whether script tools start on or off.

### B19. Decide what `!command` may do in a session

- **Why:** a message that starts with `!` runs in the user's normal shell on
  the host. The permission gate sees only the agent's tool calls, so it
  neither asks nor records it. `AGENTS.md` says user actions in a panel follow
  the same policy and audit as the agent's tools.
- **Source:** writing the engine docs, 2026-12-23
  (`handleBashCommand` in `interactive-mode.ts`; the `user_bash` event).
- **Options:** switch it off, run it through the sandboxed xonsh tool, or keep
  it and record it.

### B22. Register what the user attaches

- **Why:** `aidi @file` and `!command` put file contents in the conversation
  without registering them, unlike the agent's tools (ADR 0009, decision 4).
  Reading a file outside the case folder is not registered either.
- **Next:** route `@file` through the same registration, decide `!command`
  with B19, and decide whether reading outside the folder should ask.

### B23. Register large files without blocking

- **Why:** a file is hashed before the first command that may read it, and the
  conversation waits, even for a background task. A 3 GiB image took about
  15 seconds on this Mac.
- **Next:** let a background task include its own registration.

### B20. Hooks

- **What:** the user's own commands run at fixed moments of a session.
- **Source:** user request, 2026-12-29;
  `docs/research/mistral-vibe-harness.md` section 7.
- **Next:** a decision record. Proposed start: before a tool, after a tool, and
  notification. A hook may block or rewrite a call but never approve one, a
  failing guard blocks, and a hook does not receive API keys.

### B21. Review what Pi changed since the fork

- **Why:** `AGENTS.md` asks for manual review with security fixes first. No
  review is recorded since `b4eb35b` (2026-12-09).
- **Seen 2026-12-29:** 4,378 newer commits, about 400 of them outside Pi's
  other apps. A search of their titles for security words found two that apply
  here; titles alone can miss some.
  1. `2236bf3ad` updates `semver` to 7.8.6 (GHSA-rfgr-cjwv-66j6, moderate) and
     `vite` to 8.3.7 (GHSA-p4f5-76q4-ffq7, critical, development only).
     **Ported 2026-12-29** as the same two versions, with the helper packages
     `vite` needs.
  2. `22444492a` makes the MCP sign-in callback server answer 400 to a
     malformed address instead of throwing. Open.
- **Done when:** the second fix is ported with its upstream commit recorded,
  and the other commits have been read rather than searched.

### B24. Score Windows files

`score_file` knows only Linux programs (ADR 0013). EMBER2024 has Windows files
too: 1.2 GB for .NET, 7 GB for 64-bit, and 15 GB for 32-bit programs. They need
the other 1,872 numbers of its features, and so a parser for Windows programs
and their signatures. Decide whether that parser runs in the scorer's sandbox or
in an analysis VM.

### B25. A classifier that checks tool calls

A second look at a call that a rule allowed, inside the permission gate. It may
ask the user, never approve (ADR 0003). Start with the model provider the user
already has, in a mode that only watches, and count false alarms. XGBoost can
follow once there are enough of the user's own answers to learn from. A hosted
service such as Jev would see every command, so it needs the user's consent.

### B26. IDA as a native tool

`third_party/ida-mcp` links the official IDA MCP server (MIT). Aïdi does not
start it yet. Its main tool, `execute_python`, runs whatever Python the model
writes on the Mac with all of the user's rights, and text inside a malicious
file can steer the model. That is the unrestricted access that ADRs 0003 and
0004 rule out, so it needs containment before it is connected.

1. Test whether IDA's worker runs in a Seatbelt sandbox: no network, writing only
   in the case, its own IDA folder instead of `~/.idapro`.
2. Start the linked server that way, with pinned dependencies, only when a tool
   list names it. Give it the frozen copy of a file, never the original.
3. Every `execute_python` call goes through the permission gate and shows its
   code. Results are marked as untrusted.
4. Done: `/login` has "Select your IDA license". It lists the `.hexlic` files in
   Downloads, checks the chosen one, and stores only its path in
   `~/.aidi/ida.json`. Still open: the same for the IDA program, and using both.
5. Needs IDA 9.4 or newer with idalib, `uv`, and an ADR.

Done means: the agent decompiles a function of a case file, and an attempt from
`execute_python` to reach the network or a file outside the case fails.

## Done

- **B2, the folder is the case:** `aidi` asks once per folder, files are hashed
  and frozen before a tool reads them, and records live in `~/.aidi/cases/`
  (ADR 0009), 2026-12-29.
- **Background tasks:** a long `xonsh` command can run while the conversation
  goes on, and the agent is told when it ends or when a guest it started is up
  (ADR 0012), 2026-12-29.
- **B1, the engine's documentation set:** `docs/` in
  `engine/aidi/packages/forensic-agent/` has a page for every topic the system
  prompt names, and a test checks the paths the prompt and the code cite,
  2026-12-23.
- **Faster guest starts:** a bake prepares the image once, so a guest reaches
  its login prompt in about 8 seconds and shuts down cleanly in about one
  (ADR 0006, decision 7), 2026-12-23.
- **B3, milestone M2:** a disposable Linux guest boots and is destroyed
  (`apps/vmd/README.md`), 2026-12-23.
- **B17, the VM panel:** `/vms` and `vm_panel` show real images and guests, as
  part of the engine (ADR 0010), 2026-12-23. The synthetic preview on
  `feature/vm-management-tui-preview` is superseded.
