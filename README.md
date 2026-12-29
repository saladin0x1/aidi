<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/aidi-banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/aidi-banner-light.png">
  <img src="docs/assets/aidi-banner-dark.png" width="100%" alt="Aïdi: a pixel-art Aidi dog beside the line 'There are many agent harnesses, but this one has trust issues', and an illustrative case ledger where a model's claim stays claimed until a captured event confirms it.">
</picture>

# Aïdi

**There are many agent harnesses, but this one has trust issues.** Aïdi is an AI
harness for digital forensics and malware research on macOS that trusts
nothing it cannot check: not the guest, not the evidence, and not its own model.

> **Early, experimental research software.** Aïdi can boot and destroy
> disposable Linux guests, but it cannot run a sample in one yet, and its
> containment is untested. Do not use it with live malware
> or real case evidence. See [Current status](#current-status).

Aïdi is a personal macOS laboratory for LLM-assisted digital forensics, binary analysis, and contained malware research, created by a research enthusiast and university student.

**Aïdi works by controlling virtual machines.** It runs on the Mac as a controller: it starts disposable guests, places a sample or evidence inside, interrogates the running machine, and brings the results back as hashed, provenance-linked records. The Mac that runs Aïdi is never the subject of an investigation, and nothing a guest produces is ever executed on it.

Built for curiosity: detonate a sample in a throwaway guest, ask questions, follow the evidence, test ideas, and learn wherever the investigation leads. Aïdi is not coursework, a professional case platform, or a forensic authority. It is playful in purpose, rigorous with evidence, and strict about containment.

## How it works

This is the intended design; [Current status](#current-status) lists what exists today.

- **The host is the controller.** macOS runs the agent, the case store, and the audit log. It is trusted, and it is not analyzed.
- **Guests are the lab.** Each investigation runs in a disposable guest created from a clean base image and discarded afterwards: Apple's Virtualization.framework by default, QEMU for Windows guests and memory capture (ADR 0005). Everything inside a guest is treated as hostile.
- **The agent drives the guest, not the Mac.** The model works through narrow VM-control tools: start, snapshot and revert, run a command in the guest, collect a file, capture memory or network traffic. It is not given a general shell on the host; the one exception is a xonsh tool, on by default, confined by a macOS sandbox to the case folder, with no network (ADR 0004).
- **Everything leaving a guest becomes evidence.** Collected files and captures are hashed on arrival, stored in the case workspace, and linked to the tool run that produced them. The host may parse them read-only; it never executes them.

## Project direction

Aïdi is being built to support:

- orchestration of disposable guests (Virtualization.framework first, QEMU second): create, snapshot, revert, and destroy;
- static and dynamic analysis of samples and evidence inside guests;
- collection from guests with hash-first registration of everything that comes out;
- correlation across normalized events, entities, timelines, and tool runs;
- question-led exploration without fixed lessons or predetermined answers;
- reproducible research notes and evidence-backed findings.

## Current status

- **Implemented:** the controlled Pi-derived runtime, the forensic domain and correlation core, folders as cases, whose files are hashed and frozen before the agent reads them (ADR 0009), a case CLI (`aidi case` status, findings, report), a prototype permission gate built into the engine (ADR 0010), a hardened launcher with read-only tools and a sandboxed xonsh shell (ADR 0004), golden images baked from pinned recipes, and disposable Ubuntu guests on demand: with approval, the agent can start a fresh, air-gapped VM, read its console, and destroy it. `/vms` opens a live panel of images and VMs, and the agent can show it when asked. Long commands can run as background tasks: the conversation goes on, and the agent is told when they end (ADR 0012).
- **Not yet implemented:** anything inside a running guest (commands, sample delivery, file collection, the guest agent), Windows guests, network isolation, evidence adapters, question packs, and persistent storage beyond `case.json`.

## Getting started

Requirements: macOS 13 or later, Node.js 22.19 or later, and the Xcode Command
Line Tools (`xcode-select --install`) for the VM helper.

```text
git clone https://github.com/saladin0x1/aidi.git && cd aidi
npm install
npm --prefix engine/aidi install --ignore-scripts
npm run build && npm run build:engine      # packages and CLI first, then the engine
npm run build:vmd                         # optional: build and ad-hoc sign the VM helper
alias aidi="node $PWD/apps/cli/dist/cli.js"
```

Then:

```text
aidi vm capabilities                      # what this Mac and the helper can do
aidi vm image bake ubuntu-24.04 --from <path>   # golden image from a local copy (images/README.md)
aidi vm boot-check ubuntu-24.04           # boot a guest, see its login prompt, destroy it
aidi auth login <provider>                # store a model provider credential for Aïdi only
cd <folder with what you want to examine>
aidi                                      # asks once whether the folder is a case, then starts
aidi case status                          # what was registered as evidence so far
```

Aïdi keeps its own agent and session directories and never reads an existing Pi
installation. Every agent session starts with the permission gate loaded,
read-only tools plus the sandboxed xonsh shell with its background tasks and the
disposable-guest tools, and no project context files,
extensions, or MCP servers ([`apps/cli/README.md`](apps/cli/README.md)).

### Model providers

Six providers are enabled, each with an API key:

| Provider | Key | Endpoint |
| --- | --- | --- |
| Anthropic | `ANTHROPIC_API_KEY` | |
| DeepSeek | `DEEPSEEK_API_KEY` | `api.deepseek.com` |
| Mistral | `MISTRAL_API_KEY` | |
| OpenAI | `OPENAI_API_KEY` | |
| OpenRouter | `OPENROUTER_API_KEY` | |
| Z.AI | `ZAI_API_KEY` | the GLM Coding Plan endpoint, `api.z.ai/api/coding/paas/v4` |

Save a key with `/login` in a session, or set the variable. OpenAI and OpenRouter also offer a browser
login, because both register or name the calling app as Aïdi. The engine still
contains the other providers it inherited from Pi; they are deferred until
reviewed, and naming one says so. Logins that would need a client registered
for Aïdi, or present Aïdi as another product, are switched off: Claude
subscription tokens are refused because they work only when presenting as
Claude Code ([`docs/backlog.md`](docs/backlog.md), B14 and B15).

Whatever the agent reads can be sent to the provider you choose. For
confidential evidence, choose deliberately.

### Sharing a session

`/share` uploads the session file as a **secret** GitHub gist through the `gh`
command and prints its link; anyone with the link can read it, so never share a
session that holds confidential evidence. A viewer link is printed only when
`AIDI_SHARE_VIEWER_URL` is set. Aïdi has no hosted sharing service and never
uploads to Pi's.

## Architecture

The Pi-derived runtime lives under `engine/aidi/` and is maintained as part of Aïdi. Evidence handling, provenance, policy, tool adapters, correlation, and reporting remain in independent packages so the agent runtime never becomes the evidence system of record.

## Repository structure

| Path | Responsibility |
| --- | --- |
| `apps/cli/` | Product composition root and executable startup |
| `apps/vmd/` | VM helper (`aidi-vmd`, Swift): the only component that uses Virtualization.framework (ADR 0006) |
| `engine/aidi/` | Controlled Pi-derived runtime fork |
| `packages/core/` | Cases, evidence, provenance, policy, and findings |
| `packages/tool-adapters/` | Safe wrappers around external forensic tools |
| `packages/reporting/` | Deterministic report generation |
| `system-prompts/` | Replaceable forensic system prompts |
| `toolsets/` and `profiles/` | Named runtime capabilities and policy selection |
| `skills/` and `prompts/` | Analyst workflows and reusable prompts |
| `schemas/` | Versioned persisted and exchanged formats |
| `tests/fixtures/synthetic/` | Generated or redistributable test evidence |
| `docs/` | Architecture, decisions, and research notes |

## Starting principles

- The host controls; guests are analyzed. The Mac running Aïdi is never the subject of an investigation.
- Samples run only inside disposable guests, never on the host.
- Original evidence is immutable by default.
- Analysis output is written to a separate case workspace.
- Every material result carries provenance.
- Observations, inferences, and findings are separate concepts.
- Tool and agent actions are auditable.
- Evidence-processing tools have no network access by default.
- The Pi-derived engine boundary and upstream provenance remain explicit.
- Forensic domain logic stays independent from the agent runtime.

## Documentation

- [`docs/architecture.md`](docs/architecture.md): package boundaries, runtime data, and the security model.
- [`docs/decisions/`](docs/decisions/): architecture decision records, including the engine fork (0002), permission planes (0003), the sandboxed xonsh shell (0004), VM engines (0005), the `aidi-vmd` helper and guest agent (0006), guest network isolation (0007), contained sample execution (0008), the folder as the case (0009), the native permission gate and VM panel (0010), and background tasks (0012).
- [`docs/research/`](docs/research/): the research behind those decisions, with sources and what remains unverified.
- [`docs/backlog.md`](docs/backlog.md): deferred work, with where each item came from and what done means.
- [`AGENTS.md`](AGENTS.md): the rules every contributor, human or agent, follows. Read it before making changes.

## Security

Aïdi is built to handle hostile input, so flaws in its containment matter.
Please report vulnerabilities privately through GitHub's private vulnerability
reporting (the repository's Security tab, then "Report a vulnerability") or by
email to <0x1@saladin.su>, not in a public issue. See [`SECURITY.md`](SECURITY.md).

## License

MIT, see [`LICENSE`](LICENSE). Aïdi contains modified portions of the Pi agent
toolkit by Earendil Inc., used under the MIT License; see [`NOTICE.md`](NOTICE.md).
Aïdi is an independent project and is not an official Earendil or Pi distribution.
