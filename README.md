<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/aidi-banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/aidi-banner-light.png">
  <img src="docs/assets/aidi-banner-dark.png" width="100%" alt="Aïdi: a pixel-art Aidi dog beside the line 'There are many agent harnesses, but this one has trust issues', and an illustrative case ledger where a model's claim stays claimed until a captured event confirms it.">
</picture>

# Aïdi

**There are many agent harnesses, but this one has trust issues.** Aïdi is an AI
harness for digital forensics and malware research on macOS. It trusts nothing it
cannot check: not the guest, not the evidence, and not its own model.

[What it does](#what-it-does) · [How it works](#how-it-works) · [Getting started](#getting-started) · [Status](#status) · [Repository](#repository) · [Documentation](#documentation) · [Security](#security)

> [!WARNING]
> Early, experimental research software. Aïdi can boot and destroy disposable
> Linux VMs, but it cannot run a sample in one yet. Do not use it with live
> malware or real case evidence.

Aïdi is a personal laboratory, built for curiosity by a research enthusiast and
university student. It is not coursework, a professional case platform, or a
forensic authority.

## What it does

| Feature | What it means |
| --- | --- |
| **Agent** | A language model in a loop with tools. Six providers, each with your own key |
| **Permission gate** | Every tool call is allowed, asked, or refused. It cannot be switched off ([ADR 0010](docs/planning/decisions/0010-native-permission-gate-and-vm-panel.md)) |
| **Folders as cases** | Each file is hashed and frozen before the model reads it ([ADR 0009](docs/planning/decisions/0009-folder-is-the-case.md)) |
| **Sandboxed shell** | `xonsh` without a network. It writes only in the case's working folder ([ADR 0004](docs/planning/decisions/0004-sandboxed-xonsh-shell.md)) |
| **Malware triage** | XGBoost scores Linux programs and says what moved the score ([ADR 0013](docs/planning/decisions/0013-file-scoring-with-xgboost.md)) |
| **Reports** | When it is done, the agent writes a PDF and tells you. A number that no tool answer shows is refused. It suggests a YARA rule that was checked against the file ([ADR 0018](docs/planning/decisions/0018-reports-the-agent-writes-and-aidi-checks.md)) |
| **IDA Pro** | Your own copy, driven by the agent in a sandbox. The internet only after a separate yes ([ADR 0015](docs/planning/decisions/0015-ida-through-the-official-mcp-server.md)) |
| **Disposable VMs** | A fresh Ubuntu without a network, kept warm if you like, with a window to watch and a shell for you ([ADR 0014](docs/planning/decisions/0014-sandbox-base-warm-vms-and-window.md), [ADR 0017](docs/planning/decisions/0017-a-shell-for-the-user-in-a-vm.md)) |
| **Background tasks** | Long commands keep running while you talk ([ADR 0012](docs/planning/decisions/0012-background-tasks.md)) |

> [!NOTE]
> The language model guides and explains. It does not decide what is malware: a
> score comes from XGBoost, and a finding needs evidence.

## How it works

```mermaid
flowchart LR
    You([You]) <--> LLM[Language model]
    LLM -->|asks for a tool| Gate{Permission gate}
    Gate -->|asks when unsure| You
    Gate --> Read[Read and search]
    Gate --> Shell[Sandboxed shell]
    Gate --> Score[XGBoost score]
    Gate --> VM[Disposable VM]
    Folder[(Your files)] -->|hash and freeze| Case[(Case records)]
    Case --> Read & Shell & Score
    Score -->|saved| Case
    Case --> Report[PDF report]
```

- **The Mac is the controller.** It runs the agent, the case store, and the audit
  log. It is never the subject of an investigation.
- **VMs are the lab.** A sample may only ever run in a VM that is thrown away
  afterwards. Everything inside a VM is treated as hostile.
- **Everything has a source.** A result names the evidence, the tool, and the
  tool's version that produced it.

### The malware model

Aïdi's own XGBoost model learned from 23,000 Linux files of
[EMBER2024](https://github.com/FutureComputing4AI/EMBER2024) and was tested on
5,989 newer ones.

| Malware caught | False alarms | Caught of malware that antivirus products missed at first |
| --- | --- | --- |
| 92.1% | 1.4% | 34.7% |

[How it was trained](docs/research/elf-malware-classifier.md) has the features,
the criteria, and the limits.

## Getting started

**You need** macOS 13 or later, Node.js 22.19 or later, and the Xcode Command Line
Tools (`xcode-select --install`). The shell and the malware score also need
[xonsh](https://xon.sh), and reports need [Typst](https://typst.app)
(`brew install typst`).

```sh
git clone https://github.com/saladin0x1/aidi.git && cd aidi
npm install
npm --prefix engine/aidi install --ignore-scripts
npm run build && npm run build:engine      # packages and CLI first, then the engine
npm run build:vmd                          # the VM helper, signed on this Mac
alias aidi="node $PWD/apps/cli/dist/cli.js"
```

Then open a folder and ask:

```sh
aidi auth login <provider>                 # save a key, for Aïdi only
cd <folder with what you want to examine>
aidi                                       # asks once whether the folder is a case
```

> Which of these files look suspicious, and why?

<details>
<summary><b>Virtual machines</b></summary>

```sh
aidi vm capabilities                             # what this Mac can do
aidi vm image bake ubuntu-24.04 --from <path>    # make the image once (images/README.md)
aidi vm window ubuntu-24.04                      # boot a VM and watch its screen
aidi vm ssh                                      # a shell in it, from another terminal; no password
aidi vm boot-check ubuntu-24.04                  # boot one, wait for its login prompt, delete it
```

In a session, `/vms` opens the panel, `/vms warm` boots a VM ahead of time, and
`/vms window` shows a VM's screen. `aidi vm ssh` opens a shell in any running VM,
and the window shows what you do there. It needs no network: the VM has none.

</details>

<details>
<summary><b>Model providers</b></summary>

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
Claude Code ([`docs/planning/backlog.md`](docs/planning/backlog.md), B14 and B15).

</details>

<details>
<summary><b>Sharing a session</b></summary>

`/share` uploads the session file as a **secret** GitHub gist through the `gh`
command and prints its link; anyone with the link can read it, so never share a
session that holds confidential evidence. A viewer link is printed only when
`AIDI_SHARE_VIEWER_URL` is set. Aïdi has no hosted sharing service and never
uploads to Pi's.

</details>

> [!IMPORTANT]
> Whatever the agent reads can be sent to the model provider you choose. For
> confidential evidence, choose deliberately.

Aïdi keeps its own settings and sessions and never reads an existing Pi
installation. Every session starts without project context files, extensions, or
MCP servers ([`apps/cli/README.md`](apps/cli/README.md)).

## Status

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/planning/kanban-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/planning/kanban-light.svg">
  <img src="docs/planning/kanban-light.svg" width="100%" alt="Hand-drawn kanban board. Done: the agent, permission gate and cases; the sandboxed xonsh shell and background tasks; the XGBoost score for Linux; PDF reports with every number checked; disposable Ubuntu VMs with warm start, window and shell; defanged evaluation corpora in-tree. In progress: IDA Pro in a sandbox (setup still manual); VM protection at MVP level. Planned: actions inside a running VM; isolated network for VMs; WinDbg as a native tool; a score for Windows programs; Windows VMs; evidence adapters and question packs. Each card cites its ADRs or backlog items.">
</picture>

- [x] Agent, permission gate, cases, and reports
- [x] Sandboxed shell and background tasks
- [x] XGBoost score for Linux programs
- [x] PDF reports written by the agent, with every number checked against its source
- [x] Your own IDA Pro in a sandbox, through Hex-Rays' official MCP server (setup is still manual)
- [x] Disposable Ubuntu VMs, one kept warm, with a watch-only window and a shell
- [ ] Anything inside a running VM: commands, delivering a sample, collecting files
- [ ] Score for Windows programs
- [ ] Windows VMs
- [ ] Isolated network for VMs
- [ ] Evidence adapters and question packs

The [planning board](docs/planning/) gathers this with the decisions and backlog behind each item; [`docs/planning/backlog.md`](docs/planning/backlog.md) has the deferred work in detail.

## Repository

The runtime in `engine/aidi/` is a controlled fork of Pi. Evidence, policy, tools,
and reports live in independent packages, so the agent never becomes the system
of record.

<details>
<summary><b>Folders</b></summary>

| Path | Responsibility |
| --- | --- |
| `apps/cli/` | Product composition root and executable startup |
| `apps/vmd/` | VM helper (`aidi-vmd`, Swift): the only component that uses Virtualization.framework (ADR 0006) |
| `engine/aidi/` | Controlled Pi-derived runtime fork |
| `packages/core/` | Cases, evidence, provenance, policy, and findings |
| `packages/tool-adapters/` | Safe wrappers around external forensic tools |
| `packages/reporting/` | The report: the check of its numbers, its template, and its fonts |
| `system-prompts/` | Replaceable forensic system prompts |
| `toolsets/` and `profiles/` | Named runtime capabilities and policy selection |
| `skills/` and `prompts/` | Analyst workflows and reusable prompts |
| `schemas/` | Versioned persisted and exchanged formats |
| `tests/fixtures/synthetic/` | Generated or redistributable test evidence |
| `evals/` | Recorded evaluation corpora, defanged and manifested (ADR 0019) |
| `docs/` | Architecture, decisions, and research notes |

</details>

<details>
<summary><b>Principles</b></summary>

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

</details>

## Documentation

| Where | What |
| --- | --- |
| [`docs/architecture.md`](docs/architecture.md) | Package boundaries, runtime data, and the security model |
| [`docs/planning/`](docs/planning/) | The progress board, the decision records (ADRs), and the backlog |
| [`docs/research/`](docs/research/) | The research behind the decisions, with sources and open questions |
| [`AGENTS.md`](AGENTS.md) | The rules for every contributor, human or agent. Read it first |

## Security

Aïdi is built to handle hostile input, so flaws in its containment matter.

> [!CAUTION]
> Do not report a vulnerability in a public issue. Use the repository's Security
> tab, then "Report a vulnerability", or write to <0x1@saladin.su>. See
> [`SECURITY.md`](SECURITY.md).

## License

MIT, see [`LICENSE`](LICENSE). Aïdi contains modified portions of the Pi agent
toolkit by Earendil Inc., used under the MIT License; see [`NOTICE.md`](NOTICE.md).
Aïdi is an independent project and is not an official Earendil or Pi distribution.
