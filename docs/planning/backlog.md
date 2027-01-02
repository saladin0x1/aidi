# Backlog

Work that is decided or known but deliberately deferred. Each item says why
it exists, where it came from, and what "done" means. Add an item when a task
is postponed; move it to the done list with the commit that closes it.

Last updated 2027-01-01.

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

### B6. Record VM and background-task actions as case tool runs

- **Why:** `AGENTS.md` requires every material tool run in the case audit. The
  answers of the tools that look at the case are recorded since ADR 0018. Still
  missing: `vm_start`, `vm_stop`, `ida_open`'s answer, and what a background
  task did when nobody read its output. A destroyed guest also takes its console
  log with it, and `task.json` still says `running` if Aïdi was killed.
- **Source:** ADR 0004 follow-up, ADR 0012 decision 3.

### B7. Finish the Pi identity sweep (steps 3 to 6)

- **Source:** 2026-12-12 audit of the engine for Pi branding. The user chose
  to do steps 1 and 2 now (remove Radius and all pi.dev contact; stop
  introducing Aïdi as "pi" to providers, MCP servers, and child processes)
  and to defer the rest.
- **Done (2027-01-01):**
  3. complete. `PI_*` environment variables renamed to `AIDI_*`; ephemeral
     `pi-*` temp/log file prefixes and two Bedrock SDK middleware names
     renamed to `aidi-*`; session identifiers `pi-virtual` and
     `pi.virtual-model-state` renamed to `aidi-*`. Decided **clean break,
     no back-compat read** for old names: env vars are ephemeral and the
     session dir is fresh (pre-release), so the "read support for older
     sessions" the original item called for was intentionally skipped. The
     one behavioral consequence (a session written before the rename loses its
     virtual-model router state on reload) is recorded in ADR 0002. Follow-up (later 2027-01-01): the
     bash tool's session-env guideline and its `exposeSessionEnvironment`
     doc comment still named `PI_*`, which step 3 had missed; both now
     corrected to `AIDI_*`, with the two tests that pin the guideline. A
     rebuilt-bundle check then caught the same stale `PI_*` guideline in the
     PowerShell tool; corrected to `AIDI_*` as well.
  4. (partial) stale `.pi` path references in comments and messages fixed to
     `.aidi` (including the `aidi auth` help pointing at `~/.pi/agent/auth.json`
     and the "No MCP servers configured" hint); the `.pi-update-incomplete`
     marker file renamed to `.aidi-update-incomplete`; user-visible "Pi" brand
     strings (theme schema title/description, the "Pi-managed HTTP clients" and
     "Pi's drawn cursor" settings, the tmux "Pi works best" warning, the MCP config schema title and "coding agent" description) rebranded
     to "Aïdi".
- **Open:**
  4. (remainder) decided (2027-01-01): Aïdi exposes none of `config`,
     `install`, or `update` as a command (`main.ts` dispatches only `auth`
     and `mcp`; the built-in slash commands have `settings`/`login`/`logout`
     but none of these), so the three user-visible strings were reworded, not
     renamed: the built-in-extension conflict warning drops the dead
     `pi config`/"Built-in extensions" step, the `selfUpdateCommand`
     description no longer names a command, and the git-credentials hint
     points at `aidi -e <path>`. Decided (2027-01-02): keep the `pi config`
     resource manager (`cli/config-selector.ts` and the 940-line
     `ConfigSelectorComponent` it drives, which enable/disable extensions,
     skills, prompts, and themes per scope) and wire it into Aïdi; a brief
     removal of the entry point was reverted. Done (2027-01-02): `aidi config`
     now routes (sessionless, like `auth`/`mcp`) to the resource manager,
     global scope, using `~/.aidi/agent` paths; listed in `--help`. Caveat:
     the hardened launcher forces `--no-extensions`/`--no-mcp`, so those
     toggles are inert in a normal session; skills, prompts, and themes do
     take effect. Still to do: project-scope editing. (The startup logo is
     already Aïdi's own Atlas-dog mark in `components/aidi-logo.ts`; the
     earlier "Pi logo on login" note was stale and is dropped. The two
     `pi install`/`pi update` dev comments in `package-manager.ts` and
     `mcp/cli.ts` were reworded to drop command names Aïdi does not expose.)
  5. re-check that every line of the system prompt's Pi lineage block is
     true;
  6. decide whether to rename the extension API parameter `pi` (safe) and
     remove the `@mariozechner/pi-*` import aliases, the `"pi"` package.json
     manifest key, and the old theme symbol (these break old extensions);
     rebuild the engine bundle and re-check every help screen.
- **Note:** lineage comments that deliberately name Pi ("Upstream Pi keeps
  this", `pi.dev` history, "Pi-era skills"), the Greek-letter `Pi` symbol in
  `latex.ts`, and inherited Pi changelogs are intentionally left; the
  "Done when" below already excludes upstream references.
- **Done when:** a search of the engine source finds Pi only in attribution,
  upstream references, and the system prompt's lineage block.

### B8. Bring the engine test suite back to green

- **Why:** the engine's own suite had not been run since the import; its
  system-prompt tests still expected upstream Pi's prompt (fixed
  2026-12-12), and others may be stale.
- **Measured 2027-01-01:** a full `npm test` in `engine/aidi/` fails. Green:
  `agent-core`, `mcp`, `schema`, `telemetry`, and `tui` (after the fix below).
  Failing: `ai` (4 tests), `codemode` (7), and `forensic-agent` (95). The
  forensic-agent failures cluster by cause: stale Pi-branding assertions that
  expect `pi session`, `.pi/…`, `pi config`, `pi remove` the renamed code no
  longer emits (overlaps B7), macOS realpath quirks (`/var` vs `/private/var`),
  and 30s timeouts offline. This is a focused debugging project, not a chore,
  and part of it cannot be finished before B7's rename decisions.
- **Done 2027-01-01 (tui part):** two `native-platform.test.ts` tests needed a
  Linux X11 prebuild this macOS-only fork does not ship; they now skip when the
  prebuild is absent, so `@aidi/tui` is green and still tests the artifact on a
  Linux host.
- **Done 2027-01-01 (config-schemas part):** `config-schemas.test.ts` compared
  five generated JSON schemas to committed copies the fork never shipped, with
  no script to regenerate, so it failed with ENOENT on every run. Added the
  `generate:schemas` npm script, committed the five artifacts, and moved their
  `$id` base URL off `https://pi.dev` to `https://aidi.local` (the vmd-protocol
  precedent; AGENTS.md forbids pi.dev).
- **Done when:** `npm test` in `engine/aidi/` passes, and the root checks run
  it. Best tackled per failing package, after B7.

### B10. Audit records for `aidi vm` operations

- **Why:** `aidi vm capabilities` writes no audit record, which is fine for a
  read-only report; every operation that starts or changes a guest must be a
  recorded tool run (ADR 0006 decision 8).
- **Due:** with M2.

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

### B26. Finish IDA as a native tool

The agent can use IDA in a sandbox (ADR 0015), and `/login` stores where the
license is. Still open:

1. Set up the linked server (`third_party/ida-mcp`) with one command and pinned
   packages. Until then `serverDir` in `~/.aidi/ida.json` must name a copy that is
   already set up.
2. Limit the loopback exception to the ports the server uses.
3. Limit the decompiler's internet access to Hex-Rays, for example through a
   small proxy in Aïdi.
4. Leave the IDA tools out of the default list on a Mac without IDA.

### B27. Protect the VMs

ADR 0016 lists what is missing before a sample may run in a VM. First the sandbox
around `aidi-vmd` (ADR 0006, decision 13). Done means: the helper cannot read the
home folder or reach the network, a VM still boots, and a test proves both.

### B29. Reports: what the first version leaves out

- **More live models.** One wrote a whole report on 2026-12-30 (GLM-5.4, one
  Linux sample): three findings and two drafts were refused before the report
  was accepted, and one attempt met a bug, since fixed. Other models and other
  samples are not measured.
- **A sentence can still be wrong.** That report said that the word "wallet"
  raised the score most, and the answer it cited says otherwise. The check
  compares numbers and quoted code, not meaning. A person has to read it.
- **Numbers written as words** ("sixteen") are not checked.
- **Other languages.** The fixed parts of the page are in English.
- **Review inside a session.** Confirming a finding needs `aidi case finding
  review` with its long ID.
- **`aidi case report`** still writes the old Markdown summary.
- **Source:** ADR 0018.

### B30. Keybindings: match what other harnesses already train

- **Why.** People arrive at Aïdi with muscle memory from other agent CLIs. The
  fewer keys they have to relearn, the better. Some defaults already line up:
  `app.tools.expand` is `ctrl+o`, the same toggle other harnesses use to open a
  collapsed tool block.
- **The task.** Go through `engine/aidi/packages/forensic-agent/src/core/keybindings.ts`
  action by action, compare each default against the common conventions in
  widely used harnesses, and borrow theirs where ours differs for no reason.
- **Not now.** Deferred on purpose; this is a comfort/consistency pass, not a
  fix for anything broken.

### B31. Feature: borrow a whole TUI look from another harness

- **What.** A standing feature, not a one-off: bring another agent harness's
  feel into Aïdi as a set -- theme colors, keybindings, and prompt layout --
  so someone who lives in another CLI can carry their setup over instead of
  relearning ours. Goes further than B30, which only retunes our own defaults.
- **Open questions.** Where the config comes from (a named preset Aïdi ships, or
  a file the user imports); how wide it reaches (theme tokens and keybindings
  only, or more); and the hard line -- a borrowed theme or keymap changes the
  terminal experience only and must never touch policy, the permission gate, or
  audit (AGENTS.md: the system prompt and UI change behavior, not permissions).
- **Relation.** Do B30 (align our defaults) first; this builds on it.
- **Not now.** Future.

### B32. Feature: a plan-review side panel in the TUI

- **What.** A panel beside the session where the agent drops a written plan and
  the user comments on it line by line before work starts, then starts it,
  comments, or dismisses it -- the review flow good harnesses give a plan (seen
  in Claude Code's plan-review sidebar). Builds on Aïdi's existing panel work
  (the `/vms` panel, ADR 0010).
- **Why.** A plan in the chat scrolls away and cannot be annotated; a panel
  keeps it put and lets the user steer it precisely before anything runs.
- **Decided (2027-01-01).** The plan is a file in the case folder; comments return
  to the agent as a CustomMessage via `ctx.sendMessage`; Start approves and sends
  the comments, and the permission gate still governs each tool. A first attempt
  used a floating `ui.custom` overlay; a lab test showed overlays occlude and chop
  the transcript, do not scroll (the `/vms` overlay has the same focus problem),
  and the agent cannot open them. Pivoted to a **real split pane** that reflows the
  transcript (ADR 0020).
- **Safety.** A plan and its comments are guidance only: they never bypass tool
  policy, the permission gate, or audit (AGENTS.md: prompts and UI guide
  analysis, they do not change permissions).
- **Progress.** Shipped the split pane (ADR 0020): a docked pane (`plan-pane.ts`)
  that reflows the transcript into a narrower column beside it. `/plan` opens it, and
  the agent opens it with the `plan_panel` tool (in the default loadout and
  default-allowed in policy). It shows a plan file as rendered, wrapped markdown
  (sanitised first by `renderFileLines`), scrolls vertically (wheel, PageUp/PageDown),
  and carries a comment line that sends the user's note to the agent. "← back" or Esc
  closes it. The earlier floating file-viewer overlay and its `/view` command were
  removed; only the sanitising renderer is kept. Next: line selection and
  line-anchored comments, then the comment round-trip with Start and Dismiss.

## Done

- **B12, fuzzed the protocol parsers:** the guest frame parser already carried Go
  native fuzzing (`wire`: FuzzNext, FuzzAwaitSync); re-ran clean (~1M+ execs, no
  crash). Added fuzzing for the vmd client's JSON-RPC reader: a seeded fake-helper
  mode emits either random bytes or a random-shaped JSON object, and a property
  test over 30 seeds drives them through the real reader, asserting it always
  rejects with a VmdError, never crashing or hanging. The Swift helper's own
  reader parses only harness-generated commands, so the untrusted-facing side is
  the TS client, which this covers.

- **B11, named the guest agent's set-clock command (ADR 0006):** decision 7
  needs the host to set a restored guest's clock and record the offset, but
  decision 4's command list did not name that operation. Added `set-clock` to
  the list (the host sends the current time, the agent sets the clock and reports
  the offset applied), noting it as the one bounded state change the agent makes.

- **B9, recoverable flag on `VmdError`:** errors now carry a `recoverable`
  boolean alongside stage, code, message, and stderr (AGENTS.md error model). It
  defaults by stage -- `timeout`, `aborted`, and `exited` recoverable; `spawn`,
  `protocol`, and `remote` not -- and a caller that knows better can override it.
  Covered across every stage in the vmd tests, with an override case.

- **B35, mcp robustness fixes from the B21 review:** `StdioTransport.close()`
  now destroys its pipes at the SIGKILL deadline (`11fa0516c`), and the `close`
  handler ends the process group of a server that exited on its own
  (`99b4e678e`), both with the upstream regression tests (the close-deadline one
  confirmed to fail without the fix). Only the macOS-relevant parts were taken.
  The Windows stdio tree-kill (`06034b155`) is declined as out of scope, and the
  image-resource URI label revert (`502cda253`) needs no port: our fork predates
  the feature it reverts (`cce88ce41`, 2026-12-17), so it never carried the
  label. B21 fix #2 (`22444492a`) was ported separately.

- **B21, reviewed Pi since the fork:** read the security-relevant changes since
  `b4eb35b` across every forked package. Ported the two security fixes found by
  title search (`2236bf3ad` semver/vite bump; `22444492a` OAuth callback 400
  guard) and the ERNDL-1783 read-path resolution (`0eff2eb14`, `74be1a014`: try
  a path as written, then with its Unicode spaces normalized -- relevant to the
  hostile and evidence filenames Aïdi handles), each with the upstream tests.
  Skipped as not applicable, reasons recorded: the edit and file-mutation-queue
  path fixes (no edit tool in the loadout), the extension/resource realpath
  dedup (`#13027`, no extensions or resources at launch), and the TUI
  @-completion (`#13028`, targets `apps/p2`, which is not forked). A line-by-line
  audit of the current mcp hot spots found no unpatched bug worth a PR; the mcp
  fixes our fork still lacked were split to B35 and ported there.

- **B28, grep and find in a sandbox:** `rg` and `fd` run under a read-only Seatbelt
  profile (no network, no writing, no other program; reading only the folder to
  search, the binary, and the libraries it links), so a path that slips past the gate
  still cannot open a file outside the folder or reach the network. Proven by a test
  (`read-scan-sandbox.ts`, `sandboxedReadScan`;
  `packages/tool-adapters/test/read-scan-sandbox.test.ts`). `read` and `ls` still run
  inside Aïdi; isolating them is a larger change, left for later, 2027-01-01.
- **B33, wrapped command lines:** a command line wider than the strip now wraps
  with a hanging indent, so continuation rows line up under the code, not the
  gutter (`GutteredCodeStrip` in `extension-selector.ts`), 2027-01-01.
- **B34, the blank row between strips:** the prompt drops the gap so a command
  reads as one contiguous block, and a command longer than 12 lines is windowed
  (wheel or PageUp/PageDown) so the options stay on screen
  (`extension-selector.ts`), 2027-01-01.
- **Reports:** the agent saves findings, writes a PDF report whose numbers are
  checked against saved tool answers, and reports back (ADR 0018), 2026-12-30.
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
- **The VM panel:** `/vms` and `vm_panel` show real images and guests, as
  part of the engine (ADR 0010), 2026-12-23. The synthetic preview on
  `feature/vm-management-tui-preview` is superseded.
