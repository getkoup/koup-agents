# START HERE · Koup Agents

**13 December 2026 · Batch B `5984e27` is running locally for testing only.** It remains unmerged, untagged and unpushed. Both `main` and `origin/main` remain at `v0.2.0` (`a590032`). Check the [private GitHub project](https://github.com/orgs/getkoup/projects/3) for live status and the [repository board](PROJECT_BOARD.md#current-work) for the dated checkpoint.

| Existing issue | 13 Dec snapshot | Read next |
| --- | --- | --- |
| [#1 · Verify the v0.3.0 candidate](https://github.com/getkoup/koup-agents/issues/1) | Building | [Test results and remaining checks](product-board/progress.md#batch-b-in-integration) |
| [#2 · Decisions and restart guide](https://github.com/getkoup/koup-agents/issues/2) | Building | [Ten product decisions](product-board/README.md#ten-product-decisions) and [earlier founder choices](product-board/README.md#direction-confirmed-by-the-founder) |
| [#3 · Permitted data discovery](https://github.com/getkoup/koup-agents/issues/3) | Backlog | [First acceptance scenario](product-board/program.md#first-acceptance-scenario) |
| [#4 · Reporting parity](https://github.com/getkoup/koup-agents/issues/4) | Backlog | [Reporting roadmap](product-board/roadmap.md) and [data definitions](product-board/access-and-data.md) |

## Resume a session

1. Match the assignment to the existing issue. Check open and closed issues and project items before proposing anything new. Reuse the issue number and link to the evidence. Keep owner summaries short.
2. Compare local refs with the [release record](RELEASES.md#version-record). Verify the exact commit in the [evidence log](product-board/progress.md) before crediting a result. A documentation branch may be ahead. A tag alone cannot identify the running build.
3. Follow the [release process](product-board/release-process.md) for your role. Resume at the first unfinished check. Keep detailed evidence in Git and customer records, credentials and transcripts out of both systems.

These commands read local Git state without contacting GitHub.

```sh
git status --short --branch
git rev-parse HEAD main integration/usability-b
git rev-list --left-right --count main...integration/usability-b
git tag --list 'v*' --sort=-version:refname
```

## What matters next

Resume **#1** with Fable’s desktop and phone visual and functional checks. The scoped code recheck passed. The independent Astra reviewer still needs to decide whether the exact candidate can merge. C1 was used for Batch B’s queue ordering fix. Discovery work remains in the backlog.

Start with an everyday question. “How did Mango do yesterday, why did bookings change, and what should I do today?” Mira should discover permitted data, explain the dates and gaps, and carry the evidence into a follow-up. Saving and sharing can come later.

See the [proposed milestones](product-board/program.md#proposed-milestones), [architecture](product-board/architecture.md) and [operations](product-board/operations.md).

Work in the assigned worktree. Approval covered the initial private push and project setup. Every further GitHub change, push or publication requires exact approval. No deployment is authorized.
