# Koup Agents · Plan and acceptance

[Start here](../START_HERE.md) · [Decisions](README.md#ten-product-decisions) · [Evidence](progress.md) · [Reporting roadmap](roadmap.md) · [Operating guide](operations.md)

## Product intent

**13 December 2026 · [v0.3.13 released](progress.md#correction-review).** [#7 · Correction review](#review-a-corrected-answer), [#6 · Shared chat workflows](#shared-chat-workflows) and [#5 · Owner reporting defaults](progress.md#owner-teaching) are closed as Released. [#3 permitted discovery](https://github.com/getkoup/koup-agents/issues/3) and [#4 reporting parity](https://github.com/getkoup/koup-agents/issues/4) are in Testing pending live verification. Artifacts, dashboards and sharing are secondary. Commercialization, voice and autonomous writes are outside this phase.

1. As Owner, type “Show booking value first, then Square collections separately. Break out DM bookings.” in chat and choose **Report defaults**. The note stays in the local draft. You can also start in **Settings → Reporting rules**.
2. Select the agency or one permitted client. In chat, choose **Use these choices** to apply the suggestion to the draft. Edit the display order, whether to include permitted Square collections separately, and whether to break out DM bookings. Review the synthetic before and after, then confirm publication. Only the selected settings are shared. `/teach` stays private.
3. Select the client explicitly in chat to use its override. With **All my clients** selected, naming a client in an ordinary question leaves the picker unchanged. In history, review and confirm a restore to publish a new version. Resetting a client to v0 restores agency inheritance.

## Shared chat workflows

1. As Owner, type “When I say ‘do daily analysis’, compare yesterday’s bookings with the previous day, check cancellations, and suggest one action.” Choose **Workflow** in the composer. The original note stays in your local chat draft. You can also start in **Settings → Agents & skills → Chat workflows**.
2. Select the agency or one permitted client. Choose **Use this phrase and steps** or enter them yourself. Edit them and try “Do daily analysis!” and “Do daily analysis for Tuesday” as local examples. Only the first matches. The whole question must match after ignoring case, extra spaces and final periods, question marks or exclamation marks. Examples show guidance without calling a model or reading reports.
3. Choose **Review change**, check the scope and before and after, then confirm publication. Mira and the Account Analyst receive the steps on matching new chat questions, including authorized questions Mira routes to the Analyst. The current request, existing access and evidence rules take priority. Steps cannot authorize actions, change calculations or schedule work. Private `/teach`, team `/suggest` and report defaults stay separate.
4. Select one client explicitly in chat to use its version instead of the agency workflow. If chat prompts you to switch clients, confirm the switch before sending. Remove that version to inherit from the agency, or restore a version from history. Both require review and confirmation and create a new revision. Try the phrase again in chat.

Each scope allows 20 active phrases. History shows the latest 20 revisions for a phrase. **Cancel** during review discards editor edits. The original chat draft stays local. See [release checks and limits](progress.md#shared-chat-workflows).

## Review a corrected answer

Follow the [chat walkthrough](../AGENT_SETTINGS.md#correct-an-answer-in-chat) on desktop and phone with a signed-in member, synthetic clients and a scripted runner. See [#7 evidence](progress.md#correction-review).

1. Ask “Do daily analysis”. Choose **Correct answer**, enter “Start with the largest change and finish with one action.” and choose **Apply in this chat**. Wait for the revised reply, reload and open **Review for next time** on that reply.
2. End the scripted revision with “For next time: Lead with the largest change. End with one action.” Check that choosing either wording is deliberate and that you can edit it. Close without saving and verify nothing changed for future chats. Repeat with a one-off reply without the line. Only your own correction should be offered.
3. Choose **Review private preference**, check the client and wording, then **Save privately**. Compare a new chat for that client with another client and another member. Check that switching tabs keeps separate drafts.
4. Try **Prepare team proposal** separately. Check the specialist and text before **Submit for review**. The Owner sees your name and proposal. Test decline, then preview, acceptance and rollback on a second submission.

Repeat with a routed Analyst reply. Check that the routing acknowledgement, revoked access and View as never expose a lesson.

For the reload check, select Client A and the Analyst. Ask “How many bookings yesterday?”, apply a correction and ask again before and after reloading the same tab. Verify that Client A stays selected and the correction still guides the follow-up. Switch to Client B and check that its answer uses the default. Select **All my clients**, reload and verify the choice persists. Check that a new chat starts clean and an unsent draft stays separate. If access to a remembered client is lost, require a fresh choice before sending.

## First acceptance scenario

“How did Mango do yesterday, why did bookings change, and what should I do today?” Use the same question to check discovery (#3) and parity with Platform (#4).

1. Resolve the authorized client, calendar day, time zone and comparison. Reuse a standard report when possible. Discover approved datasets, joins and definitions before any permitted flexible query. With queries disabled, eligible standard reports still work.
2. Trace booking creation, cancellations and remaining totals to Platform. Reconcile parsing, vehicle fields, prices, attribution and payment coverage. Keep unmatched and unpriced rows visible. Never treat expected value as collected revenue.
3. Give the supported answer first. Name sources, dates and gaps. Separate observations from possible causes and recommend one next action. If payments are unavailable, retain supported counts and withhold collections. A handoff cannot expand access.
4. Ask “Which campaigns?” Retain dates and filters. Confirm a different client before switching, recheck grants and read fresh evidence. Let the person cancel a longer investigation without losing unrelated chat.

**Later extension.** Investigate seven days across ads, creatives, leads, bookings, cancellations, sales follow-up and collections. Then ask “Make this a dashboard, send me a morning brief, share with Meet and assign the corrective work.” Preview changes and recipients, respect each reader’s access and recover from a partial failure without duplicating work.

**Preserve operations.** Keep the existing coordinator, Analyst, Meta, Sales, creative team and QC, Liaison, Safety, Account Success, cards, approvals, daily tickets, scheduled briefs, watchdog and day 3 and 7 checks. Reporting improvements cannot publish ads, change a budget, grant a skill or send an external message. Real writes require separately configured execution, authorization and receipts. Until then present simulated effects explicitly.

### Analyst discovery checklist

For [#3](https://github.com/getkoup/koup-agents/issues/3), checked items cover offline tools, runtime fixtures and prompt inputs for the [first scenario](#first-acceptance-scenario). Both #3 and #4 remain open. Live answers, real provider cancellation and Platform parity remain unverified.

- [x] **[Query only](../../packages/mcp/test/discovery.test.ts).** Revoke `report` but allow `query_data`. Keep permitted views. Do not read the report-only booking clock or expose its time zone or derived “yesterday”.
- [x] **[Reports only](../../packages/mcp/test/daily-analysis.test.ts).** Disable `query_data`. Keep eligible `booking_counts` available. Deny view schemas, flexible queries and record lists.
- [x] **[Signed-in investigation](../../apps/runtime/tests/mango-investigation.test.ts).** Route Mira’s question to the Analyst, carry the authorized Denver dates and comparison into the source follow-up, then recheck access. A scripted runner exercises the dispatcher and tools. Model choices remain unverified.
- [x] **[Meta and GHL off](../../packages/mcp/test/reports.test.ts).** With report access and a saved daily goal of 5, offer `client_summary` for the goal alone. Actuals stay unknown. Remove the goal and the summary must disappear.
- [x] **[Coverage](../../packages/mcp/test/reports.test.ts).** Check source freshness and requested dates separately. A missing or deleted-only UTC creation day is unknown. An all-cancelled cohort has zero remaining. [Chat guidance](../../apps/runtime/tests/daily-analysis-prompt.test.ts) calls for explicit dates and disclosure of gaps.
- [x] **[Daily DM](progress.md#daily-dm-bookings).** Request one `booking_breakdown` grouped by UTC day over the whole inclusive range. Follow `nextOffset` as needed. Missing days are unobserved. A label or “new” status cannot prove a first-ever booking without reliable identity and complete prior history.
- [x] **[“Which campaigns?”](../../apps/runtime/tests/followups.test.ts)** Recheck grants and carry Mango, 9–11 December 2026, daily `America/Denver` grouping and the DM and non-cancelled filters. Flag unsupported filters or clocks before answering. Meta leads use account days. Exact campaign bookings use agency days and require a [verified match](../../packages/mcp/test/daily-analysis.test.ts). A DM label alone gives no campaign credit.
- [x] **[Stop the current investigation](../../apps/runtime/tests/stop-turn.test.ts).** Preserve earlier replies and unrelated queued questions. With a [controlled runner](../../apps/runtime/tests/stop-delivery.test.ts), cancellation before delivery prevents the late answer and keeps the interrupted session out of the next question.

## Issue keys

Use the existing [GitHub issue numbers](../START_HERE.md) for work and the original A1–E4 keys below for acceptance. Keep both stable if a milestone moves. One issue may cover several keys. Search before proposing another issue and link the existing evidence.

## Proposed milestones

These are planning options only. They set no release dates, tags or GitHub milestones. Prefer small independently useful releases with at most four concurrent feature tracks.

| Proposal | Outcome to prove |
| --- | --- |
| v0.4 | Answer the first scenario with traceable data discovery and Platform calculations (C1, C2). |
| v0.5 | Reconcile specialist evidence, explain gaps and keep investigations cancellable (D4, E3). |
| v0.6 | Carry safe follow-ups and editable, scoped memory across routine work (B1, B2, C3). |
| v0.7 | Teach, test, review and restore skills and workflows through Owner controls (C3, D3). |
| v0.8 | Trace workflow and connector coverage while preserving human approvals (D3, E1, E2). |
| v0.9 | Extend saved work, dashboards and reader-safe collaboration (C4, D1, D2). |
| v1.0 | Demonstrate reliable internal daily use, isolation and recovery (E3, E4). No launch or deployment is implied. |

## Original acceptance catalogue

Batch numbers preserve the original grouping. Use the [release process](release-process.md) for ownership and gates. A listed capability can be partially implemented or deferred.

| Batch | Feature | Acceptance |
| --- | --- | --- |
| 1 | A1 · Everyday intelligence | Mira answers everyday questions without a business lookup. A narrow authorized booking report can run directly. Investigations still route to the Analyst. Access, safety, skills and tool histories remain authoritative. |
| 1 | A2 · Booking facts | Distinct non-deleted creations, cancellations within that group and remaining totals by local day. Show deletions separately. Check named time zones, daylight saving and coverage. Preserve the UTC operational definition. |
| 1 | A3 · Follow-up context | Preserve approved scope and filters through a queued question, clarification and specialist handoff. No future, foreign or denied report context. |
| 1 | A4 · Support privacy | Owner preview starts with permissions and layout. Viewing one specific chat requires a separate audited read-only action. No leaking through lists, artifacts, streams or navigation. |
| 2 | B1 · Conversation controls | Confirm a typed switch to a different authorized client. Keep the prior selection on decline. Resolve ambiguous names safely and fix pinned specialist switching. Keep drafts, queue, retry and streaming reliable. |
| 2 | B2 · Coaching and memory | Apply a correction now. Offer editable private memory or a reviewed shared suggestion. Preserve conversation, person, client and agency boundaries. Include scope, history and rollback where supported. |
| 2 | B3 · Effective access and connections | Show effective reports, detail and query limits, blockers, source mapping, freshness and impact of revocation. Admin client management and separately delegated assignments stay distinct. |
| 2 | B4 · Private saved work | Save the delivered answer on request, index pins across the person's chats, revalidate access, preserve exact revision and failed refresh behavior. Keep chat tables simple. |
| 3 | C1 · Report intelligence | Catalog datasets, fields, relationships, clocks, grants and freshness. Choose standard reports before bounded custom exploration. Compare periods and reconcile attribution without guessed joins. |
| 3 | C2 · Business rules | Version definitions, units, exceptions, per-client overrides and calculations. Owner preview, tests, publish, restore and historical version references. Include DM, website and form lead counters, CPL, CAC, ROAS, expected value and actual collections by currency. |
| 3 | C3 · Agent management | Identity, knowledge, instructions, tools, rules, workflows, assignment, usage, run analytics, feedback review, test playground and recoverable versions. Never auto-grant powers from learning. |
| 3 | C4 · Artifacts and components | Original-date refresh versus run for yesterday. Versioned additions, evidence-backed drill-down and export. Reuse validated KPI, table, trend, bar, funnel, breakdown, gallery, timeline, insight and action components. No generated executable UI. |
| 4 | D1 · Reusable dashboards | Chat-created layouts with attached pages and views, remembered sorting, client selection, permitted portfolio ranking, saved time zone then client-local fallback. |
| 4 | D2 · Collaboration | Any creator can invite selected teammates. Only Owner shares to everyone eligible. Creator may grant shared page editing. Enforce grants on each read and edit, revision conflicts and revocation. |
| 4 | D3 · Daily operations | Briefs and agency audits stay distinct. Proactive missing sync, follow-up, creative, upload, goal and approval exceptions. Deduplicate next actions and link evidence to task cards. |
| 4 | D4 · Specialist analysis | Analyst coordinates Meta and Sales evidence. Track creative fatigue, stuck deals, response times and outcomes. Account Success measures impact. Connect editor to asset to ad to booking only with verified identifiers. |
| 5 | E1 · Upload preparation | Route Agent 1 tasks through production, AI and human QC. Prepare drafts with validated placement, copy, files and assignment. Separate preparation, upload, activation, budget and approval. |
| 5 | E2 · Connector execution | Common read coverage, separate write authority and idempotent receipts. Plan Meta publishing, GHL workflow operations, notifications and push with reconciliation before retry. Keep live execution off pending explicit authorization and operational readiness. |
| 5 | E3 · Reliability | Measure time to first text, answer time, failures, per-tool costs and accuracy. Preserve responsive streams, safe concurrent reads, session isolation, bounded retries and recoverable checkpoints. |
| 5 | E4 · Agency pilots | Authenticated tenant membership, isolated app DB, source role, secrets, Hermes home, queues, storage, backups, usage and emergency controls. Rehearse restore and cross-agency denial before shared hosting. |

## What counts as delivered

Record the exact revision, behavior, test results, limitations, schema and profile dependencies, recovery steps and next work. Verify direct and denied paths, stale and genuinely empty sources, role changes and historical references. Include Fable’s delegated visual and functional evidence for UI work. Track review, merge, tag, push and running version separately.
