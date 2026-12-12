# Backlog

Work that is decided or known but deliberately deferred. Each item says why
it exists, where it came from, and what "done" means. Add an item when a task
is postponed; move it to the done list with the commit that closes it.

Last updated 2026-12-12.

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

### B3. `aidi-vmd` milestones M2 to M8

- **Source:** `apps/vmd/README.md` (Roadmap), ADR 0006 decisions 14 and 15.
- **Next:** M2, boot and destroy one air-gapped Linux guest.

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

### B6. Record xonsh runs as case tool runs

- **Why:** `AGENTS.md` requires every material tool run in the case audit;
  xonsh runs are audited by the gate but not recorded as case tool runs.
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

### B14. Decide on logins that borrow other products' identities

- **Why:** `AGENTS.md` says Aïdi uses its own provider attribution and OAuth
  clients. Some subscription logins borrow other products' identities:
  Anthropic uses Claude Code's client ID and a `claude-cli` user agent,
  GitHub Copilot presents as VS Code, Meta uses Muse's CLI client, and Kimi
  uses the Kimi CLI client.
- **Source:** 2026-12-12 engine audit; the user chose to backlog the
  decision.
- **Options:** remove them (API keys only for those providers), or keep them
  and record the exception in `AGENTS.md` and an ADR.

## Done

None yet.
