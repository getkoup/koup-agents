# START HERE · Koup Agents

Work in the standalone private [getkoup/koup-agents](https://github.com/getkoup/koup-agents) repository. Koup Platform is a separate project.

**13 December 2026 · Start of [#8](https://github.com/getkoup/koup-agents/issues/8).** First prove that a signed-in teammate can ask Mira for yesterday’s performance, understand the booking change, choose one action and follow up by campaign. Start with the [Mango example, owners and end-to-end checks](product-board/capabilities.md#daily-performance-review).

## Resume a session

1. Open the [private GitHub project](https://github.com/orgs/getkoup/projects/3) for live status. Read the existing issue, owner and latest evidence. Check closed issues before creating another. The [dated checkpoint](PROJECT_BOARD.md#current-work) explains where work began.
2. Check your assigned worktree and exact revision. The #8 integration branch started at `931da27` on `main`. The branch list shows only branches present locally. A fresh clone may omit `integration/performance-review`.

   ```sh
   git status --short --branch
   git rev-parse HEAD 'v0.3.13^{}'
   git branch --list --format='%(refname:short) %(objectname)' main integration/performance-review
   git rev-list --left-right --count 931da27...HEAD
   git log -1 --oneline
   ```

3. Match the revision to the [evidence](product-board/progress.md). Resume the first unfinished check for your role. Record what worked, what remains unknown and who acts next. Keep customer data, secrets and transcripts out of the record.

## What matters next

Use the [agreed capability order](product-board/capabilities.md) and [acceptance examples](product-board/program.md). The [founder decisions](product-board/README.md#ten-product-decisions), [architecture](product-board/architecture.md) and [operations guide](product-board/operations.md) give context.

At the start of #8, the last [private source release](RELEASES.md#version-record) was **v0.3.13** at `eb40290`. The later `main` commit updated documentation. The release included no activation or deployment. Verify the running build and live results separately.

**Before starting runtime or MCP on v0.3.12 or v0.3.13**, apply migrations through 0017 and [replay all repeatables in order](RELEASES.md#version-record), including 30 then 90.

Only the independent reviewer merges the approved commit locally. The coordinator handles [routine reviewed, non-force pushes and issue updates](product-board/release-process.md#approval-boundary) for this private repository. Rollout, provider actions and access changes require separate authorization.
