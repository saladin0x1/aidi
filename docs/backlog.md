# Backlog

Work that is decided or known but deliberately deferred. Each item says why
it exists, where it came from, and what "done" means. Add an item when a task
is postponed; move it to the done list with the commit that closes it.

Last updated 2026-12-23.

## Open

### B1. Write the engine's documentation set

- **Why:** the system prompt's `<docs>` section tells the model to read
  `engine/aidi/packages/forensic-agent/docs/index.md` and its topic
  documents, and that local documentation outranks its knowledge of Pi. The
  `docs/` folder does not exist and the package `README.md` is a 223-byte
  stub, so the model is sent to files it cannot find.
- **Source:** system prompt review, 2026-12-12 (`src/core/system-prompt.ts`,
  `getDocsPath()` and `getReadmePath()` in `src/config.ts`).
- **Done when:** `docs/index.md` links one document per topic the prompt
  names (harness, forensic policy, tools, sessions, providers, extensions,
  MCP, security), plus the Pi-to-Aïdi name mapping, the permission gate, the
  xonsh shell, and `aidi-vmd`; the package README describes Aïdi; a test
  checks that every path the prompt names exists.
- **Also cover:** `/share` (secret gist only, `AIDI_SHARE_VIEWER_URL`), the
  enabled and deferred providers, OAuth logins that are off, MCP sign-in
  without Client ID Metadata Documents, and no default model catalog. These
  changed on 2026-12-12 and 2026-12-16 and are described today only in the
  root README and commit messages.
- **Until then:** the prompt points at missing files. Pointing `<docs>` at
  the repository's `README.md`, `AGENTS.md`, `docs/architecture.md`, and
  `docs/decisions/` is the interim fix if one is needed.

### B2. Implement ADR 0009, the folder is the case

- **Source:** `docs/decisions/0009-folder-is-the-case.md`.
- **Done when:** the six steps run in order with tests: folder-to-case lookup
  under `~/.aidi/cases/`; registration with hash, clone, and verify; the
  first-start question in the launcher; registration inside the permission
  gate; xonsh's writable directory moved; architecture, README, and CLI help
  updated.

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

### B6. Record xonsh and VM runs as case tool runs

- **Why:** `AGENTS.md` requires every material tool run in the case audit;
  xonsh and `vm_*` runs reach the permission audit but are not recorded as
  case tool runs. A destroyed guest also takes its console log with it.
- **Source:** ADR 0004 follow-up.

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
- An Aïdi hook contract that may deny or rewrite but never approve, failing
  closed (`docs/research/mistral-vibe-harness.md` section 7).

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
  1. **bug:** `ANTHROPIC_OAUTH_TOKEN` is read before `ANTHROPIC_API_KEY`, so
     with both set every Anthropic request fails;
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

## Done

- **B3, milestone M2:** a disposable Linux guest boots and is destroyed
  (`apps/vmd/README.md`), 2026-12-23.
- **B17, the VM panel:** `/vms` and `vm_panel` show real images and guests, as
  part of the engine (ADR 0010), 2026-12-23. The synthetic preview on
  `feature/vm-management-tui-preview` is superseded.
