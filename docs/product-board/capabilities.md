# Koup Agents · Capability order

[Start here](../START_HERE.md) · [GitHub project](https://github.com/orgs/getkoup/projects/3) · [Dated checkpoint](../PROJECT_BOARD.md#current-work) · [Acceptance catalogue](program.md) · [Evidence](progress.md)

**13 December 2026 · Start of #9.** [Teach a calculation](#teach-a-calculation) is Building. [#10–17](#specialist-investigations) remain in the backlog. GitHub holds live status and detailed tasks.

## Daily performance review

**[#8](https://github.com/getkoup/koup-agents/issues/8)** · “How did Mango do yesterday, why did bookings change, and what should I do today?” Then ask “Which campaigns?”

Use one report to compare yesterday or any 1–7 days with the preceding period of equal length. For example, 12 new bookings minus 2 cancellations leaves 10. Yesterday, 10 minus 3 leaves 7. Two fewer creations and one extra cancellation explain the drop of three. Ads and follow-up timing alone cannot establish its cause.

The [v0.3.14 checks](progress.md#daily-performance-review) passed with a scripted runner. Use the following cases to check later changes.

| Owner | What to prove |
| --- | --- |
| MCP data · [reports](../../packages/mcp/src/reports.ts) | Reconcile created, cancelled and remaining bookings. Show deletions separately. Label the booking time zone, agency campaign day, Meta account day and UTC contact window. Use permitted Meta and GHL data only. Count contacts with any outbound activity, including automation, and the staff-linked subset. Neither proves delivery. |
| Runtime follow-ups · [conversation context](../../apps/runtime/src/clarification.ts) | Explain source gaps and suggest one action. For the campaign question, recheck access and retain the client, dates, comparison and filters. Flag incompatible clocks or filters. Preserve unmatched bookings and stop on lost access. |
| Signed-in journey · [performance review and campaign follow-up](../../apps/runtime/tests/performance-review-journey.test.ts) | Send both questions through sign-in, routing, tools and delivery. Check the answer against known inputs. Repeat with an unavailable source and a revoked grant. Verify supported facts survive missing data and denied facts stay private. |

**One combined check.** Freeze one commit. Run builds, tests and the signed-in journey alongside one independent review of the combined work. Record revision, role, expected and observed results, evidence type and gaps. Label scripted, browser and authorized live checks separately. If a blocker changes the commit, rerun affected checks and independently review only the fix and its effects. Track minor follow-ups on the issue. Follow the [release process](release-process.md) for Fable checks, merge and approval limits.

## After the daily review

### Teach a calculation

*Released in v0.3.15 as named calculations. The unreleased Mira build replaces them with Owner-managed [calculation rules](../MIRA.md#business-rules-and-client-overrides), without the signed preview, and does not carry existing calculations over.*

**[#9](https://github.com/getkoup/koup-agents/issues/9)** · “Use spend per qualified lead for Mango.” Ask which leads count. In the synthetic example, USD 120 in spend divided by four website and two form leads gives **USD 20 per lead**. Eight DM leads are excluded. A source label alone cannot prove qualification.

From chat or Settings, preview the inputs, units, clock, filters and exclusions. Check missing values and a zero denominator. Reject unsafe formulas and incompatible currencies. A member can propose a change. The Owner confirms the agency rule or client exception. Show the formula and version in an authorized report. Check access, saved results, Platform measures, unaffected clients, inheritance and rollback.

### Specialist investigations

**[#10](https://github.com/getkoup/koup-agents/issues/10)** · “Explain the last seven days across ads, creative, bookings, sales and payments.” Route each need once and show progress. Offer the specialist discussion on request. Resolve disagreements or name unknowns in one sourced answer with one recommendation. Keep a useful answer on timeout or revocation. Test Stop and follow-up. Revisit the recorded decision against its success measure without claiming causality.

### Follow through each morning

**[#11](https://github.com/getkoup/koup-agents/issues/11)** · “Which clients need attention and who acts today?” Preview, confirm and pause the schedule for stale sources, missed goals and delayed work. Verify clients, time zone and recipients. Keep personal briefs separate. Retry, revoke access and run a second day. Each exception has evidence, one authorized task, an owner and a due date. Show open, overdue and resolved outcomes without duplicates.

### Test specialist skills

**[#12](https://github.com/getkoup/koup-agents/issues/12)** · “Teach Sales to flag slow follow-up.” Compare a draft and published behavior from chat and Settings. Show knowledge, workflow, source, tools and effective scope. Try varied, unrelated and denied questions without actions. Verify Owner approval, a later answer, revocation and restore. Measure quality and usage without reading private chats.

### Reuse and share dashboards

**[#13](https://github.com/getkoup/koup-agents/issues/13)** · “Rank my clients and share a campaign page.” Preserve report version, filters and dates. Test yesterday across time zones and currencies. Keep the last good version if refresh fails. Creators invite individuals. Only the Owner can share with everyone eligible. Test separate editing rights, concurrent edits and restore. Recheck access on open, drill-down, export, refresh and edit after revocation.

### Prepare a creative draft

**[#14](https://github.com/getkoup/koup-agents/issues/14)** · “Prepare this approved task for upload.” Trace assignee, asset version, copy, placement and account through AI and human quality checks, correction and acceptance. Reject missing inputs, wrong clients and stale revisions. Retry without duplication. Draft approval leaves upload, publication, activation and budget untouched.

### Verify connector actions

**[#15](https://github.com/getkoup/koup-agents/issues/15)** · “Preview a notification.” Require separate read and action permissions for Meta, GHL and notifications. In a sandbox, verify the exact target, revision, approval, limits, expiry, revocation and Stop. Record intent and a deduplication key before sending. Reconcile timeouts before retry and show a receipt or unresolved outcome. Separate simulations from each authorized pilot. Real writes stay off.

### Measure quality and recover work

**[#16](https://github.com/getkoup/koup-agents/issues/16)** · “Stop a long investigation while another client asks a quick question.” Benchmark ordinary, complex and denied requests for accuracy, first text, completion time, handoffs, failures and known costs. Compare with a baseline and agreed thresholds. Mark unknown costs. Exercise disconnect, late answers, retry, lease loss and restart without duplicate effects or leaked context. Show safe operator recovery.

### Rehearse an isolated agency pilot

**[#17](https://github.com/getkoup/koup-agents/issues/17)** · “Two agencies have a client with the same name.” Verify authenticated membership, reassignment, revocation, audited support and emergency controls. Prove separation of data, profiles, queues, links, schedules, approvals and backups. Rehearse migration, backup, restore, rollback and incident response in disposable environments. Record a separate readiness decision before any authorized rollout.
