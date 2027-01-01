# Permission, persistence, and containment patterns in coding agents

> Research note for Aïdi. Last reviewed 2026-12-10.
>
> Scope: Claude Code, OpenCode, Codex CLI, Gemini CLI, and Goose. This is a
> mechanism comparison, not a security certification. Product behavior changes
> quickly; pinned source snapshots are listed below.

## Executive conclusion

The strongest reusable lesson is not a particular menu or rule syntax. It is a
separation of authority:

1. **Intent policy** decides whether an action is allowed, denied, or requires a
   person.
2. **Capability enforcement** constrains canonical paths, arguments, tools, and
   destinations regardless of the prompt answer.
3. **Containment** limits what the resulting process can do at the operating
   system or virtual-machine boundary.
4. **Audit** records what was proposed, who or what decided, the scope of the
   decision, and what actually ran.

The reviewed products combine these planes in materially different ways.
OpenCode explicitly says its permission system is a UX feature and not a
sandbox. Codex makes the policy/sandbox distinction explicit and enables an
OS-enforced sandbox by default. Claude Code has a shell sandbox, but it is off
by default and does not cover file tools, MCP servers, or hooks. Gemini CLI has
both legacy full-process and newer tool-level sandbox mechanisms, both disabled
by default in the pinned schema. Goose recommends an external VM or container;
no general host sandbox boundary was established in the reviewed source.

For Aïdi, a model must never be the permission authority. Exact command-text
matching remains a bypassable guard. Evidence immutability, network egress, and
sample execution must be enforced by typed adapters and disposable QEMU guests,
not by remembered approvals or classifier confidence.

## Evidence method

### Source tiers

| Tier | Evidence | How it is used |
| --- | --- | --- |
| 1 | Official product documentation and security statements | Product promises, supported configuration, documented defaults, and stated threat boundaries |
| 2 | Canonical source and tests at a pinned commit | Runtime mechanism, ordering, persistence shape, and regression evidence |
| 3 | Registry and repository operational metadata | Publication/removal timestamps, merged remediation, and other externally observable events |
| 4 | Community issues and press reports | Leads and qualified incident context only; never the sole basis for an architecture claim |

When documentation conflicts with canonical source, both are recorded. Source
and tests are treated as evidence of the reviewed snapshot, not as a timeless
promise. No proprietary package artifact or leaked source was retrieved for this
review.

### Pinned open-source snapshots

| Project | Branch reviewed | Commit |
| --- | --- | --- |
| [OpenCode](https://github.com/anomalyco/opencode) | `dev` | [`60350127951e223fb40a171d79637b4993468de2`](https://github.com/anomalyco/opencode/tree/60350127951e223fb40a171d79637b4993468de2) |
| [Codex](https://github.com/openai/codex) | `main` | [`fa16aac8053cba61278a31911cd0ea63971f950a`](https://github.com/openai/codex/tree/fa16aac8053cba61278a31911cd0ea63971f950a) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `main` | [`35ffa2f5c33482848418bda71b8e3585b93d2d6b`](https://github.com/google-gemini/gemini-cli/tree/35ffa2f5c33482848418bda71b8e3585b93d2d6b) |
| [Goose](https://github.com/aaif-goose/goose) | `main` | [`1e8021b9d08d997240476e260dbf1ffa71e63626`](https://github.com/aaif-goose/goose/tree/1e8021b9d08d997240476e260dbf1ffa71e63626) |

Claude Code is proprietary. Its mechanism section relies on current official
documentation and Anthropic's published auto-mode design note.

## Comparative mechanism matrix

| Product | Policy resolution | Remembered approval | Non-interactive behavior | Containment boundary |
| --- | --- | --- | --- | --- |
| Claude Code | `deny`, then `ask`, then `allow`; first match in that order. Explicit asks and denies remain in force in auto mode. | Bash: durable per repository and command; file modifications: session only; web approvals have documented repository/domain scopes. | `dontAsk` denies calls that would prompt. Auto mode terminates after its denial limit when no human UI is available. | Optional OS sandbox for shell commands and descendants only; off by default; file tools, MCP servers, hooks, mods, and helpers are outside it. |
| OpenCode | Ordered rules; last matching rule wins. Multi-resource checks use `deny > ask > allow`. Saved approvals settle asks but do not override configured allow/deny. A later policy layer may only hard-deny. | Durable project-scoped allow patterns chosen by the tool. | Clients must choose how to handle asks; configured denies remain enforced. | No sandbox by design; project recommends Docker or a VM. |
| Codex | Sandbox determines technical reach; approval policy governs boundary crossings. `.rules` matches argv prefixes and combines matches with `forbidden > prompt > allow`. | Session cache only reuses `ApprovedForSession` for every serialized key. Durable command prefixes live in `.rules`. Human-only checkpoints bypass reusable approval. | `approval_policy = "never"` does not prompt; the sandbox remains separately configurable. | OS-enforced by default: Seatbelt on macOS, `bwrap` plus seccomp on Linux, and Windows implementations. Network is off by default. |
| Gemini CLI | Rules are sorted by descending priority; the first match wins. Shell parsing and safety checks can downgrade or deny after a match. | Auto-saved TOML rules may be mode-specific; sandbox expansion can be session or persistent. | The default decision becomes `DENY` when non-interactive; explicit rules can still determine an action. | Legacy full-process and tool-level sandboxes exist but are disabled by default in the pinned schema. macOS `permissive-open` allows broad reads and network while restricting writes. |
| Goose | Tool permissions include `AlwaysAllow`, `AskBefore`, and `NeverAllow`. Inspection merging preserves denial. Smart Approval uses an LLM to classify read-only or low-risk requests. | `permission.yaml` stores tool-level user and smart settings. A separate context-hashed store supports allow/deny records and expiry. | No single general headless rule was established in this review. Official docs say Autonomous mode is the default. | No general built-in host sandbox established; `SECURITY.md` recommends a dedicated VM or container. |

## Product findings

### Claude Code

#### Policy and prompts

The current [permissions documentation](https://code.claude.com/docs/en/permissions)
states that rules are evaluated in the fixed order `deny`, `ask`, `allow`, and
that the first match in that order decides. Specificity does not let a narrow
allow carve through a broad deny. The same monotonic ordering holds between ask
and allow.

The documentation now explicitly warns that Bash patterns are command-text
matches, not a security boundary. For example, `Bash(rm *)` does not match
`/bin/rm ...` or `bash -c 'rm ...'`. Claude Code parses many compound commands,
wrappers, substitutions, and redirections, but recommends sandboxing when a
filesystem or network restriction must hold independently of invocation text.
This supports Aïdi's correction from “hard floor” to “command guard.”

Prompt persistence is deliberately uneven:

- Bash standing approval is saved to `.claude/settings.local.json` and applies
  per repository and command pattern.
- File-modification approval lasts until the session ends.
- WebFetch and WebSearch use repository/domain scopes described in the prompt.
- A prompt offers a durable option only when it can display the scope it will
  grant.

Settings and permission files reload during a running session, so removal can
take effect on a later tool call. Managed, command-line, local, project, and user
settings have documented precedence, while permission lists merge across
sources.

#### Auto mode

Anthropic's [auto-mode design note](https://www.anthropic.com/research/claude-code-auto-mode)
describes a separate classifier that reviews actions otherwise requiring an
approval. It also publishes residual error: on Anthropic's 52-example real
“overeager action” set, the deployed two-stage pipeline had a reported 17%
false-negative rate. Anthropic says auto mode is not a drop-in replacement for
careful human review on high-stakes infrastructure.

This is useful comparative evidence but not an authority model for Aïdi. A
classifier may add a risk signal or recommend escalation. It cannot authorize
sample execution, evidence mutation, network egress, or a human-only finding
review.

#### Sandbox

The [sandbox documentation](https://code.claude.com/docs/en/sandboxing) makes
five boundaries explicit:

1. the sandbox is off by default;
2. it covers Bash, PowerShell, Monitor, and their child processes;
3. built-in file/web tools, MCP servers, hooks, mods, LSP servers, and helpers
   run outside it;
4. unsupported or unavailable sandbox dependencies fall back to unsandboxed
   execution unless `sandbox.failIfUnavailable` is enabled;
5. a denied command can request an unsandboxed retry unless strict sandbox mode
   disables that path.

Aïdi should copy the explicit coverage display and fail-if-unavailable concept,
not the partial boundary. A QEMU execution profile must fail closed if its guest
or containment prerequisites are unavailable.

### OpenCode

The canonical repository is
[`anomalyco/opencode`](https://github.com/anomalyco/opencode), whose default
branch is `dev`. Older references to `sst/opencode` are stale.

The official [permissions guide](https://opencode.ai/docs/permissions/) and
[pinned evaluator](https://github.com/anomalyco/opencode/blob/60350127951e223fb40a171d79637b4993468de2/packages/core/src/permission/policy.ts)
show ordered last-match-wins rules. The evaluator's bare fallback is `ask`, but
the shipped base policy begins with a wildcard allow and then adds narrower
rules, so typical effective behavior must be assessed from the composed policy,
not from the fallback function alone. Operations spanning several resources use
an effect lattice: any deny wins, otherwise any ask wins, otherwise allow.

Saved approvals are a distinct fallback policy. The source says fallback
settles only an `ask`; it preserves an existing configured `deny` or `allow`.
This prevents a durable user approval from silently reversing a policy decision.
The [saved-permission service](https://github.com/anomalyco/opencode/blob/60350127951e223fb40a171d79637b4993468de2/packages/core/src/permission/saved.ts)
and [SQL schema](https://github.com/anomalyco/opencode/blob/60350127951e223fb40a171d79637b4993468de2/packages/core/src/permission/sql.ts)
store unique `(project_id, action, resource)` grants.

OpenCode's [security statement](https://github.com/anomalyco/opencode/blob/60350127951e223fb40a171d79637b4993468de2/SECURITY.md)
is unusually direct: there is no sandbox, the permission system is a UX
feature, and true isolation requires Docker or a VM. It also says opt-in server
mode is unauthenticated unless `OPENCODE_SERVER_PASSWORD` is set.

Aïdi should adopt OpenCode's distinction between override and ask-settling
layers, but not its broad default access or unsandboxed execution model.

### Codex CLI

OpenAI's [agent approvals and security](https://developers.openai.com/codex/agent-approvals-security)
and [sandbox](https://developers.openai.com/codex/sandboxing) pages explicitly
separate sandbox mode from approval policy. The default local posture keeps
network access off and uses an OS-enforced sandbox, typically limiting writes to
the workspace. Approval governs requests to cross that boundary.

Codex's experimental [rules](https://developers.openai.com/codex/exec-policy)
match command argument arrays rather than only a raw command string. For safely
splittable shell chains, each command is evaluated and the most restrictive
result wins. For complex shell syntax, Codex conservatively treats the shell and
full script as one invocation. Rules can include positive and negative examples
that are checked when they load.

The pinned source adds two particularly strong patterns:

- [`with_cached_approval`](https://github.com/openai/codex/blob/fa16aac8053cba61278a31911cd0ea63971f950a/codex-rs/core/src/tools/sandboxing.rs)
  skips a prompt only when every serialized key is already
  `ApprovedForSession`; it stores only that decision.
- [`approvals.rs`](https://github.com/openai/codex/blob/fa16aac8053cba61278a31911cd0ea63971f950a/codex-rs/core/src/tools/approvals.rs)
  states that managed human checkpoints cannot be satisfied by hooks,
  automatic review, or reusable approvals. The
  [regression test](https://github.com/openai/codex/blob/fa16aac8053cba61278a31911cd0ea63971f950a/codex-rs/core/tests/suite/scenarios_managed_human_approval_tests.rs)
  requires a fresh unique human decision for repeated executions.

Current Codex also offers model-based automatic approval review. Its official
documentation says review failures fail closed and the reviewer does not change
the sandbox boundary. Aïdi should retain the latter property but reserve final
authority for policy and people.

Codex's optional OpenTelemetry events include structured tool decisions and keep
prompt text redacted by default. This is a useful observability model, although
Aïdi's case audit ledger must remain local, deterministic, and independent of
optional telemetry.

### Gemini CLI

The [policy documentation](https://github.com/google-gemini/gemini-cli/blob/35ffa2f5c33482848418bda71b8e3585b93d2d6b/docs/reference/policy-engine.md)
and [engine source](https://github.com/google-gemini/gemini-cli/blob/35ffa2f5c33482848418bda71b8e3585b93d2d6b/packages/core/src/policy/policy-engine.ts)
agree on priority ordering: rules are sorted from highest priority to lowest and
the first matching rule decides. The engine then applies additional shell and
safety logic. Parsing failures, excessive wrapper depth, unresolved expansion,
redirection, and command substitution are treated conservatively in the
reviewed tests. The
[shell regression suite](https://github.com/google-gemini/gemini-cli/blob/35ffa2f5c33482848418bda71b8e3585b93d2d6b/packages/core/src/policy/shell-safety-regression.test.ts)
checks unauthorized chains, pipes, substitutions, and redirects.

The constructor sets the unmatched default to `DENY` in non-interactive mode
and `ASK_USER` otherwise. This is a good fail-closed pattern, with one caveat:
an explicit matching rule can still allow an action. Aïdi's headless mode should
make that override explicit in the profile and should never silently translate
an unavailable prompt into approval.

Gemini's auto-saved policy updater uses a temporary file and rename, cleans up
after write failure, and has fallback behavior for cross-device or busy rename
errors. This is better than direct overwrite, though the review did not
establish stale-writer merge guarantees equivalent to Goose's locked reread.

#### Documentation/source discrepancies

Two discrepancies are material:

1. [`docs/cli/trusted-folders.md`](https://github.com/google-gemini/gemini-cli/blob/35ffa2f5c33482848418bda71b8e3585b93d2d6b/docs/cli/trusted-folders.md)
   says folder trust is disabled by default, while
   [`isFolderTrustEnabled`](https://github.com/google-gemini/gemini-cli/blob/35ffa2f5c33482848418bda71b8e3585b93d2d6b/packages/cli/src/config/trustedFolders.ts#L31-L35)
   evaluates `settings.security?.folderTrust?.enabled ?? true`.
2. The policy guide warns that workspace `.gemini/policies/*.toml` files are
   currently non-functional and links open issue
   [#18186](https://github.com/google-gemini/gemini-cli/issues/18186).

Aïdi should expose effective configuration and test documented defaults against
runtime values. A security-sensitive setting that is loaded but ineffective is
worse than a visible unsupported feature.

#### Sandbox

In the pinned [settings schema](https://github.com/google-gemini/gemini-cli/blob/35ffa2f5c33482848418bda71b8e3585b93d2d6b/packages/cli/src/config/settingsSchema.ts),
legacy full-process sandboxing has no enabled default and `security.toolSandboxing`
defaults to `false`. The sandbox guide documents explicit opt-in through `-s`,
`GEMINI_SANDBOX`, or settings. On macOS, the default `permissive-open` Seatbelt
profile permits broad reads and network while limiting writes to the project.
That is useful damage reduction, not a confidentiality boundary.

### Goose

Goose exposes `AlwaysAllow`, `AskBefore`, and `NeverAllow` levels in
[`permission.rs`](https://github.com/aaif-goose/goose/blob/1e8021b9d08d997240476e260dbf1ffa71e63626/crates/goose/src/config/permission.rs).
The same file persists `permission.yaml` by taking an exclusive lock, rereading
the latest durable map, applying one mutation, syncing a temporary file, and
atomically replacing the destination. The
[stale-manager regression test](https://github.com/aaif-goose/goose/blob/1e8021b9d08d997240476e260dbf1ffa71e63626/crates/goose/tests/permission_persistence.rs)
proves that a stale process adding an unrelated grant cannot restore a permission
that another process revoked.

This is the clearest reviewed example of revocation-safe persistence. Atomic
rename alone is insufficient; the critical property is lock, reread current
state, mutate, replace, and refresh in-memory state.

Goose also has a separate
[`tool_permissions.json` store](https://github.com/aaif-goose/goose/blob/1e8021b9d08d997240476e260dbf1ffa71e63626/crates/goose/src/permission/permission_store.rs)
keyed by a hash of tool arguments, with optional expiry and temporary-file
replacement. It retains a human-readable context string, which is convenient
but may contain secrets. Aïdi should not copy that field into its permission
residue.

Smart Approval delegates read-only classification to an LLM. Its prompt treats
request IDs, tool names, and arguments as untrusted and defaults uncertain calls
to not-read-only. Downstream inspection merging is monotonic: the
[precedence tests](https://github.com/aaif-goose/goose/blob/1e8021b9d08d997240476e260dbf1ffa71e63626/crates/goose/tests/tool_inspection_permission_precedence.rs)
prove that a later “require approval” result cannot resurrect an already denied
request.

The official [permission guide](https://github.com/aaif-goose/goose/blob/1e8021b9d08d997240476e260dbf1ffa71e63626/documentation/docs/guides/managing-tools/goose-permissions.md)
says Autonomous mode is the default. Goose's
[`SECURITY.md`](https://github.com/aaif-goose/goose/blob/1e8021b9d08d997240476e260dbf1ffa71e63626/SECURITY.md)
recommends a dedicated VM or container and human confirmation for significant
actions. Aïdi should copy the stale-writer tests, not the autonomous default or
model-mediated authority.

## Claude Code 2.1.88 publication incident

This incident is relevant to Aïdi's release engineering, but the available
evidence supports only a narrow conclusion.

### Independently observed facts

- npm's `time` metadata records `@anthropic-ai/claude-code` `2.1.88` at
  `2026-03-30T22:36:48.424Z`.
- A direct registry query for `@anthropic-ai/claude-code@2.1.88` returned
  `npm error 404 No match found for version 2.1.88` during this review.
- Public issue
  [`anthropics/claude-code-action#1135`](https://github.com/anthropics/claude-code-action/issues/1135)
  records downstream 404 failures for the pinned native build.
- Anthropic collaborator PR
  [`anthropics/claude-code-action#1142`](https://github.com/anthropics/claude-code-action/pull/1142),
  titled “Pin Claude Code to 2.1.87,” was merged on 2026-04-01 and says it
  reverts the `2.1.88` and `2.1.89` version bumps.

These facts establish that a `2.1.88` publication was recorded and later became
unavailable, with an official downstream pin back to `2.1.87`.

### Qualified claim

Community issue
[`anthropics/claude-code#41666`](https://github.com/anthropics/claude-code/issues/41666)
and press reports allege that the npm package contained a roughly 59.8 MB
`cli.js.map` exposing a large amount of proprietary TypeScript source. This
review did not retrieve the package, inspect the map, or locate an Anthropic
postmortem confirming its exact contents or the reason for removal. The source
map statement therefore remains a secondary claim, not an independently
verified fact.

No permission or sandbox architecture conclusion in this document relies on
that alleged artifact. Those sections use official documentation and canonical
open-source code.

### Aïdi release-engineering lesson

The incident supports a general packaging control even without accepting the
unverified content claim:

- release from an explicit file allowlist, not an entire build directory;
- run `npm pack --dry-run --json` and inspect the exact file manifest;
- reject unexpected `.map`, fixture, credential, case, and source-tree files;
- keep source maps out of public artifacts unless publication is intentional;
- scan the packed artifact, not only the repository;
- pin downstream actions to an available version and test installation before
  changing the default;
- retain an artifact manifest and hashes so a withdrawn build can be identified
  without redistributing it.

Aïdi's current engine TypeScript base configuration emits external source and
declaration maps with `inlineSources: true`, while the forensic-agent package
allowlists the whole `dist/` directory. The bundled CLI disables source maps,
but the unbundled `dist/` output can still contain maps. Before any publication,
Aïdi must narrow the package manifest or add a prepack rejection check.

## Requirements for Aïdi

### Required before broader tool enablement

| Requirement | Rationale | Current status |
| --- | --- | --- |
| Separate intent, adapter enforcement, and containment | A prompt answer cannot enforce evidence immutability or egress | Architecture accepted in [ADR 0003](../decisions/0003-permission-intent-and-containment.md); adapters and QEMU enforcement remain incomplete |
| Monotonic denial | Saved grants, hooks, classifiers, or stale state must not revive a denial | Core evaluates `deny -> ask -> allow`; regression coverage must expand across adapters and persistence |
| Human-only checkpoints | Model or automation cannot confirm findings or authorize high-risk execution | Required by policy; finding-state enforcement remains incomplete |
| Fail closed without a UI | An unavailable prompt must not become approval | Invalid policy now falls back to conservative decisions; an explicit headless gate is still required |
| Least-scope approval | Avoid prefix widening and cross-session surprise | Prototype uses exact-request, process-local approval only |
| Secret-minimal residue | Commands, paths, and refusal explanations can contain case data or credentials | Prototype audit stores a SHA-256 request fingerprint and bounded metadata, not raw arguments |
| Revocation-safe durable storage | Atomic overwrite alone can restore stale grants | No durable approval store is implemented; any future design must lock, reread, mutate, replace, and test stale writers |
| Effective-policy inspection | Documentation and loaded configuration can diverge | Not implemented |
| Sandbox prerequisite failure is fatal for sample execution | Fallback to host execution violates the QEMU boundary | Not implemented |
| Package artifact allowlist and scan | Build outputs may disclose source, fixtures, or secrets | Not implemented; current `dist/` package allowlist needs remediation before release |

### Permission decision contract

A material Aïdi permission decision should carry:

- request ID and stable request fingerprint;
- case and session IDs where applicable;
- tool and typed capability, not only a display name;
- actor: user, policy, system, or advisory classifier;
- decision: allow, ask, deny, abort, or unavailable;
- source rule and precedence layer;
- scope: once, exact session request, durable rule, or human-only checkpoint;
- policy version and effective containment profile;
- timestamp and revocation reference;
- separately redacted normalized arguments in the case tool-run ledger;
- whether the action actually started, failed, timed out, was truncated, or was
  blocked after approval by an adapter or containment check.

A fingerprint is useful for correlation but is not a substitute for the
redacted tool-run record. Conversely, the permission residue should not retain a
secret-bearing command merely to make the audit human-readable.

### Shell policy

Aïdi should expose narrow forensic tools instead of expanding a generic shell
allowlist. Where shell access remains available for development:

- command-text guards are labelled heuristic and bypassable;
- every compound command is treated as multiple capabilities when sound parsing
  is possible;
- unparseable or dynamically evaluated commands require a fresh human decision
  or are denied by profile;
- command approval never authorizes filesystem paths, network destinations, or
  sample execution that the adapter/containment layer rejects;
- direct process spawning with an argument array is preferred for product tools.

## Decision

Aïdi will not copy one product's permission system wholesale. It will combine:

- Claude Code's explicit rule precedence, scope display, and sandbox coverage
  disclosure;
- OpenCode's separation between configured policy and saved ask-settling grants;
- Codex's OS-boundary model, argv-oriented rules, strictest-match behavior, and
  fresh human checkpoints;
- Gemini CLI's fail-closed headless default, policy simulation, and shell
  regression testing;
- Goose's lock-reread-atomic-replace persistence and stale-revocation tests.

It will reject broad autonomous defaults and model self-authorization. The
forensic authority remains typed policy, enforced adapters, explicit human
review, and disposable QEMU containment.
