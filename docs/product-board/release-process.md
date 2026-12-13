# Release process

Keep releases small. Run at most four concurrent feature tracks, with at most four features per batch. The coordinator delegates, monitors and communicates. An independent Astra tracker keeps [evidence by revision](progress.md). The founder delegated desktop and phone workflow testing to Fable.

## One shared record

Use the [linked private GitHub project](https://github.com/orgs/getkoup/projects/3) for live status. Its states are **Backlog**, **Ready**, **Building**, **Review**, **Testing**, **Blocked** and **Released**. Check the [existing issues](../START_HERE.md), including closed work and project items, before proposing a new one. Reuse the issue for corrections. Keep the owner summary to the result, blocker if any, next action and evidence link. Keep decisions, acceptance examples and detailed results in Git.

## Check one exact candidate

1. **Prepare one candidate.** Feature owners implement and check their changes. The integrator combines them, records the exact commit and reports compilation and build results separately from tests.
2. **Try it as a user.** Fable uses the T3 browser on desktop and phone in the relevant roles. Check the running revision. Record visual and functional results separately, including steps, expected behavior and objections. The founder need not repeat the clicks.
3. **Review the exact commit.** Assign one independent Astra release reviewer to each candidate. The reviewer must be separate from the implementers, integrator and Fable tester. The reviewer checks the changes, evidence and objections and gives a verdict for that commit.
4. **Resolve objections.** Urgent defects block release. The feature owner or integrator fixes the problem and supplies a new commit. Rerun affected checks, including Fable’s scenarios, and get fresh independent review of the exact changes. Track minor follow-ups with an owner and acceptance example on the existing issue.
5. **Merge locally.** Only the assigned reviewer may merge the exact approved commit into local `main` after all required checks pass. If the commit changes, repeat the affected checks and review. Follow the [version and recovery guide](../RELEASES.md#releasing-a-batch).

An outstanding result is **pending**. A known obstacle is **blocked**. A fix can be Building while release acceptance is blocked. Record merge, tag, push and running revision separately.

## Approval boundary

The founder authorized the coordinator to handle routine non-force pushes of reviewed `main` and new version tags to private [getkoup/koup-agents](https://github.com/getkoup/koup-agents) without repeated confirmation. This includes updating related issue and [project](https://github.com/orgs/getkoup/projects/3) status, recording evidence and closing completed issues. Only the independent reviewer may merge locally after the checks pass.

This approval excludes other repositories, deployments, real provider actions, access or visibility changes, force pushes, deletions and destructive operations. Keep future automation and external execution behind disabled flags pending human review.
