# Release process

Opus builders work in parallel on up to four features at a time, with at most four features per batch. The coordinator delegates, monitors and communicates. Keep [evidence by revision](progress.md) and bundle documentation with the next feature for the same review and build.

## One shared record

Use the [linked private GitHub project](https://github.com/orgs/getkoup/projects/3) for live status. Its states are **Backlog**, **Ready**, **Building**, **Review**, **Testing**, **Blocked** and **Released**. Check the [existing issues](../START_HERE.md), including closed work and project items, before proposing a new one. Reuse the issue for corrections. Keep the owner summary to the result, blocker if any, next action and evidence link. Keep decisions, acceptance examples and detailed results in Git.

## Check one exact candidate

1. **Prepare one candidate.** Builders check their changes. The integrator combines them, records the exact commit and reports compilation and build results separately from tests.
2. **Review and test in parallel.** One independent reviewer, Opus or Astra as assigned, examines the exact combined commit while automated checks run. The reviewer must be separate from the builders, integrator and Fable tester. Consider the evidence and objections in one review. A passing commit needs no second review.
3. **Check affected workflows.** For relevant UI changes, Fable verifies the running revision and tests desktop and phone in the T3 browser with the affected roles. Record visual and functional results separately, including steps, expected behavior and objections. The founder need not repeat the clicks.
4. **Resolve objections.** Urgent defects block release. The builder or integrator supplies a corrected commit. Limit fixes, repeat checks and independent re-review to the affected scope, including any affected Fable scenarios. Log minor polish on the existing issue with an owner and acceptance example.
5. **Merge locally.** Only the assigned reviewer may merge the exact approved commit into local `main` after all required checks pass. If the commit changes, repeat the affected checks and review. Follow the [version and recovery guide](../RELEASES.md#releasing-a-batch).

An outstanding result is **pending**. A known obstacle is **blocked**. A fix can be Building while release acceptance is blocked. Record merge, tag, push and running revision separately.

## Approval boundary

The founder authorized the coordinator to handle routine non-force pushes of reviewed `main` and new version tags to private [getkoup/koup-agents](https://github.com/getkoup/koup-agents) without repeated confirmation. This includes updating related issue and [project](https://github.com/orgs/getkoup/projects/3) status, recording evidence and closing completed issues. Only the independent reviewer may merge locally after the checks pass.

This approval excludes other repositories, deployments, real provider actions, access or visibility changes, force pushes, deletions and destructive operations. Keep future automation and external execution behind disabled flags pending human review.
