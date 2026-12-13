# START HERE · Koup Agents

**13 December 2026 · [v0.3.13 released](RELEASES.md#version-record).** At release, private [getkoup/koup-agents](https://github.com/getkoup/koup-agents) `main` and the annotated tag were verified at `eb40290`. See [how to review a corrected answer](AGENT_SETTINGS.md#correct-an-answer-in-chat) and [checks and recovery](product-board/progress.md#correction-review). No activation or deployment accompanied the release.

**Before starting runtime or MCP for v0.3.12 or v0.3.13**, apply migrations through 0017 and [replay all repeatables in order](RELEASES.md#version-record), including 30 then 90.

**#3 and #4 · Testing.** Both await live verification. Check the [live project](https://github.com/orgs/getkoup/projects/3).

| Existing issue | 13 Dec snapshot | Read next |
| --- | --- | --- |
| [#1 · Verify v0.3.0](https://github.com/getkoup/koup-agents/issues/1) | Closed · Released | [Release evidence and polish](product-board/progress.md#batch-b-at-5984e27) |
| [#2 · Decisions and restart guide](https://github.com/getkoup/koup-agents/issues/2) | Closed · Released | [Ten product decisions](product-board/README.md#ten-product-decisions) and [earlier founder choices](product-board/README.md#direction-confirmed-by-the-founder) |
| [#3 · Permitted data discovery](https://github.com/getkoup/koup-agents/issues/3) | Testing | [First acceptance scenario](product-board/program.md#first-acceptance-scenario) |
| [#4 · Reporting parity](https://github.com/getkoup/koup-agents/issues/4) | Testing | [Reporting roadmap](product-board/roadmap.md) and [data definitions](product-board/access-and-data.md) |
| [#5 · Teach Mira a shared reporting rule, preview it and undo it](https://github.com/getkoup/koup-agents/issues/5) | Closed · Released | [Owner walkthrough](product-board/program.md#product-intent) |
| [#6 · Shared chat workflows](https://github.com/getkoup/koup-agents/issues/6) | Closed · Released | [Teach, test and restore a workflow](product-board/program.md#shared-chat-workflows) |
| [#7 · Review a corrected answer](https://github.com/getkoup/koup-agents/issues/7) | Closed · Released | [Signed-in checks](product-board/program.md#review-a-corrected-answer) and [evidence](product-board/progress.md#correction-review) |

## Resume a session

1. Match the assignment to the existing issue. Check open and closed issues and project items before proposing anything new. Reuse the issue number and link to the evidence. Keep owner summaries short.
2. Compare local refs with the [release record](RELEASES.md#version-record). Verify the exact commit in the [evidence log](product-board/progress.md) before crediting a result. A documentation branch may be ahead. A tag alone cannot identify the running build.
3. Follow the [release process](product-board/release-process.md) for your role. Resume at the first unfinished check. Keep detailed evidence in Git and customer records, credentials and transcripts out of both systems.

These commands read local Git state without contacting GitHub.

```sh
git status --short --branch
git rev-parse HEAD main 'v0.3.13^{}' origin/main
git rev-list --left-right --count main...HEAD
git tag --list 'v*' --sort=-version:refname
```

## What matters next

For #3 and #4, use the [first acceptance scenario](product-board/program.md#first-acceptance-scenario). “How did Mango do yesterday, why did bookings change, and what should I do today?” Find only permitted data, explain dates and gaps, and carry the evidence into a follow-up. Use #4 to check calculations against [Platform definitions](product-board/roadmap.md#5-one-definition-for-booking-value-and-collected-money).

See the [proposed milestones](product-board/program.md#proposed-milestones), [architecture](product-board/architecture.md) and [operations](product-board/operations.md).

Work in the assigned worktree. The coordinator handles [routine reviewed pushes and related issue updates](product-board/release-process.md#approval-boundary) for this private repository without repeated confirmation. Deployment is outside that approval.
