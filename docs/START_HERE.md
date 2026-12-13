# START HERE · Koup Agents

**13 December 2026 · [v0.3.0 released locally](RELEASES.md#batch-b-release-notes).** At tagging, local `main` and the annotated tag both pointed to `5984e27`. The private remote was at `a590032` (`v0.2.0`). No push or deployment accompanied this release. This checkpoint was written after tagging.

**#3 · Permitted discovery.** After release, local work began on permission-aware `describe_data` for the Analyst. At this checkpoint, period comparisons and #4 definitions and parity had not started. The table records the issue states at that time. Check the [live project](https://github.com/orgs/getkoup/projects/3) for updates and the [repository board](PROJECT_BOARD.md#current-work) for the local handoff.

| Existing issue | 13 Dec snapshot | Read next |
| --- | --- | --- |
| [#1 · Verify v0.3.0](https://github.com/getkoup/koup-agents/issues/1) | Building | [Release evidence and polish](product-board/progress.md#batch-b-at-5984e27) |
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
git rev-parse HEAD main 'v0.3.0^{}' origin/main
git rev-list --left-right --count main...HEAD
git tag --list 'v*' --sort=-version:refname
```

## What matters next

Use the [first acceptance scenario](product-board/program.md#first-acceptance-scenario). “How did Mango do yesterday, why did bookings change, and what should I do today?” Find only permitted data, explain dates and gaps, and carry the evidence into a follow-up. Use #4 to check calculations against [Platform definitions](product-board/roadmap.md#5-one-definition-for-booking-value-and-collected-money).

See the [proposed milestones](product-board/program.md#proposed-milestones), [architecture](product-board/architecture.md) and [operations](product-board/operations.md).

Work in the assigned worktree. Approval covered the initial private push and project setup. Every further GitHub change, push or publication requires exact approval. No deployment is authorized.
