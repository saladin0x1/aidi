# Planning

Where Aïdi is and where it is going, in one place: the board, the decision records
behind each capability, and the deferred work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="kanban-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="kanban-light.svg">
  <img src="kanban-light.svg" width="100%" alt="A hand-drawn kanban board with three columns. Done: agent, permission gate and cases; sandboxed xonsh shell and background tasks; XGBoost score for Linux programs; PDF reports with every number checked; disposable Ubuntu VMs with warm start, window and shell; defanged evaluation corpora in-tree. In progress: IDA Pro in a sandbox, setup still manual; VM protection at MVP level. Planned: actions inside a running VM; isolated network for VMs; WinDbg as a native tool; a score for Windows programs; Windows VMs; evidence adapters and question packs. Each card cites the ADRs or backlog items behind it.">
</picture>

The board is generated, not drawn by hand: [`kanban.py`](kanban.py) reads the card
list (which mirrors the README [Status](../../README.md#status) section) and writes
`kanban-light.svg` and `kanban-dark.svg`. A fixed seed makes the output byte-stable,
so regenerating produces no spurious diff:

```sh
python3 docs/planning/kanban.py docs/planning
```

Columns are about what is **built**, not about a decision's status: an ADR can be
`Accepted` while the capability it describes is still planned.

## In this folder

| Where | What |
| --- | --- |
| [`decisions/`](decisions/) | Architecture decision records (ADRs): why things are the way they are, one decision per file |
| [`backlog.md`](backlog.md) | Deferred work and what "done" means for each item (the `B` numbers the board cites) |
| `kanban.py`, `kanban-*.svg` | The board and its generator |
