# START HERE · Koup Agents

Work in the standalone private [getkoup/koup-agents](https://github.com/getkoup/koup-agents) repository. Koup Platform is a separate project.

**Current work · Mira intelligence (unreleased).** The branch builds on `v0.3.15` (`8b0db03`). Mira reads data and asks specialists herself; prompts, knowledge, business rules and learning replace reporting rules, chat workflows and named calculations. Read [How Mira and the agents work](MIRA.md), the [draft release notes](RELEASES.md#unreleased) and the [contract changes](intelligence/contract-changes.md). No release, tag or rollout is authorized.

The checkpoint below describes the earlier #9 calculation rules work. Its features are replaced in this build and kept here as history.

**13 December 2026 · Building [#9 Calculation rules](https://github.com/getkoup/koup-agents/issues/9).** Start with [Mango’s cost per website or form lead](product-board/capabilities.md#teach-a-calculation). The Owner should be able to preview the calculation, approve it for the agency or one client and undo it. Keep the original Platform measure available.

## Resume a session

1. Open the [private GitHub project](https://github.com/orgs/getkoup/projects/3) for live status. Read the existing issue, owner and latest evidence. Check closed issues before creating another. The [dated checkpoint](PROJECT_BOARD.md#current-work) explains where work began.
2. Check your assigned worktree. Central integration uses `integration/calculation-rules` from `5b73ab7` (v0.3.14). The separate `integration/calculation-prep` worktree started at `931da27`, before #8. The branch list shows only local branches.

   ```sh
   git status --short --branch
   git rev-parse HEAD 'v0.3.14^{}'
   git branch --list --format='%(refname:short) %(objectname)' main integration/calculation-rules integration/calculation-prep
   git rev-list --left-right --count 5b73ab7...HEAD
   git log -1 --oneline
   ```

3. Match the revision to the [#9 checkpoint and synthetic walkthrough](product-board/progress.md#calculation-rules). Central integration includes verified prep through `cac6248`. Check [signed-in calculation approval and restore](../apps/runtime/tests/mango-investigation.test.ts) alongside the official reports. Keep the [Mango investigation and campaign follow-up](../apps/runtime/tests/performance-review-journey.test.ts) passing.

## What matters next

Use the [agreed capability order](product-board/capabilities.md) and [acceptance examples](product-board/program.md). The [founder decisions](product-board/README.md#ten-product-decisions), [architecture](product-board/architecture.md) and [operations guide](product-board/operations.md) give context.

The latest [private source release at this checkpoint](RELEASES.md#version-record) was **v0.3.14** at `5b73ab7`. The [scripted performance review](product-board/progress.md#daily-performance-review) passed. Live model and data checks remain open under #3 and #4. No activation or deployment accompanied the release.

**For v0.3.12 through v0.3.14**, apply migrations through 0017 and [replay all repeatables in order](RELEASES.md#version-record), including 30 then 90, before starting runtime or MCP.

**For the unreleased Mira build**, follow [Upgrade](MIRA.md#upgrade): back up the database, apply migrations 0019–0027 and every repeatable in order, and re-render the Hermes profiles. Restore the backup to roll back.

**For the #9 candidate** (released as v0.3.15), any rollout needs [migration 0018](../packages/db/migrations/0018_calculation_rules.sql) and all repeatables in order, including 30, [46](../packages/db/repeatable/46_calculations.sql) and 90, before either runtime or MCP starts. No rollout is authorized.

Only the independent reviewer merges the approved commit locally. The coordinator handles [routine reviewed, non-force pushes and issue updates](product-board/release-process.md#approval-boundary) for this private repository. Rollout, provider actions and access changes require separate authorization.
