# START HERE · Koup Agents

**13 December 2026 · GitHub handoff.** Private [getkoup/koup-agents](https://github.com/getkoup/koup-agents) `main` and the annotated [v0.3.8 tag](RELEASES.md#version-record) were verified at `b076e40`. The release covers [Platform fixtures and evidence follow-ups](product-board/progress.md#platform-fixture-evidence). No activation or deployment accompanied it.

**Resume #3 and #4 · Building.** Check [sales follow-up timing and booking status evidence](product-board/progress.md#sales-and-booking-evidence) and the [live project](https://github.com/orgs/getkoup/projects/3). Before activating either the candidate runtime or MCP server, reapply [30_views.sql](../packages/db/repeatable/30_views.sql) and [90_grants.sql](../packages/db/repeatable/90_grants.sql) in that order.

| Existing issue | 13 Dec snapshot | Read next |
| --- | --- | --- |
| [#1 · Verify v0.3.0](https://github.com/getkoup/koup-agents/issues/1) | Closed · Released | [Release evidence and polish](product-board/progress.md#batch-b-at-5984e27) |
| [#2 · Decisions and restart guide](https://github.com/getkoup/koup-agents/issues/2) | Closed · Released | [Ten product decisions](product-board/README.md#ten-product-decisions) and [earlier founder choices](product-board/README.md#direction-confirmed-by-the-founder) |
| [#3 · Permitted data discovery](https://github.com/getkoup/koup-agents/issues/3) | Building | [First acceptance scenario](product-board/program.md#first-acceptance-scenario) |
| [#4 · Reporting parity](https://github.com/getkoup/koup-agents/issues/4) | Building | [Reporting roadmap](product-board/roadmap.md) and [data definitions](product-board/access-and-data.md) |

## Resume a session

1. Match the assignment to the existing issue. Check open and closed issues and project items before proposing anything new. Reuse the issue number and link to the evidence. Keep owner summaries short.
2. Compare local refs with the [release record](RELEASES.md#version-record). Verify the exact commit in the [evidence log](product-board/progress.md) before crediting a result. A documentation branch may be ahead. A tag alone cannot identify the running build.
3. Follow the [release process](product-board/release-process.md) for your role. Resume at the first unfinished check. Keep detailed evidence in Git and customer records, credentials and transcripts out of both systems.

These commands read local Git state without contacting GitHub.

```sh
git status --short --branch
git rev-parse HEAD main 'v0.3.8^{}' origin/main
git rev-list --left-right --count main...HEAD
git tag --list 'v*' --sort=-version:refname
```

## What matters next

Use the [first acceptance scenario](product-board/program.md#first-acceptance-scenario). “How did Mango do yesterday, why did bookings change, and what should I do today?” Find only permitted data, explain dates and gaps, and carry the evidence into a follow-up. Use #4 to check calculations against [Platform definitions](product-board/roadmap.md#5-one-definition-for-booking-value-and-collected-money).

See the [proposed milestones](product-board/program.md#proposed-milestones), [architecture](product-board/architecture.md) and [operations](product-board/operations.md).

Work in the assigned worktree. The coordinator handles [routine reviewed pushes and related issue updates](product-board/release-process.md#approval-boundary) for this private repository without repeated confirmation. Deployment is outside that approval.
