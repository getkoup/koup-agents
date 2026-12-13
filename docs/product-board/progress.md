# Koup Agents · Baseline progress

**13 December 2026 · `63fc9a0` · All 20 items have open acceptance work.** Only docs changed between the [guide](README.md) revision `e5e8514`, local tag `v0.1.0` at `b31c5a4` and this baseline. The [manifest](../../package.json) says `0.0.0`. A1–E4 are [program identifiers](program.md). See the [delivery record](../PROJECT_BOARD.md) for releases.

Each item starts with local code evidence, followed by what remains against the [roadmap](roadmap.md). Examples are acceptance targets. Observed results appear at the end. Profile instructions alone prove neither enforcement nor installation.

## Program checklist

### Batch 1

- [ ] **A1 · Everyday intelligence.** The [prompt](../../apps/runtime/src/prompt.ts) encourages short answers, but [Mother](../../hermes/souls/mother.md) starts with context and [lacks a report tool](../../packages/db/src/seed-data.ts). Answer “2 + 2” with 4 without a business read, handoff or artifact. Give Mira one typed, audited booking report subject to Analyst, client, source and skill checks. Route investigations to Analyst.
- [ ] **A2 · Booking facts.** [UTC creation counts](../../packages/db/src/workspace.ts) exclude deletions and cancellations. [Briefs](../../apps/web/src/components/briefs/ReportView.tsx) show cancellations separately. Preserve both. Count distinct creations from local midnight up to the next midnight, with cancellations from that group, remaining total, status timestamp and coverage. Confirm deletion handling.
- [ ] **A3 · Follow-up context.** [Clarification](../../apps/runtime/src/clarification.ts) requires an adjacent, exact Mother refusal. [Successful report history](../../apps/runtime/src/report-events.ts) stops at card creation. Resolve “Mangoo” → “Mango Hand Car Wash” across specialist replies. Bind queued “add revenue” to that completed turn. Retain Dec 9–11, zone, client IDs, campaign level, statuses, page and measures. Exclude later, unrelated or revoked evidence.
- [ ] **A4 · Support privacy.** [View as](../../apps/runtime/src/api/routes-personal.ts) audits entry and exit. The [router](../../apps/runtime/src/api/router.ts) blocks edits but [chat reads](../../apps/runtime/src/api/routes-chat.ts) inherit teammate visibility. Default to layout and permissions. Enforce a separate audited chat selection across lists, search, navigation, links, artifacts and streams. Clear it on exit.

### Batch 2

- [ ] **B1 · Conversation controls.** [ChatView](../../apps/web/src/components/chat/ChatView.tsx) allows specialist changes that [pinned chats reject on send](../../apps/runtime/src/api/routes-chat.ts). Offer a new chat instead. Confirm typed client switches among eligible matches. Preserve drafts, queue order, stop, [retry](../../apps/runtime/src/chat-tasks.ts) and replay.
- [ ] **B2 · Coaching and memory.** [Commands](../../apps/web/src/components/chat/commands.ts) stage preferences and suggestions. [Studio](../../apps/runtime/src/studio.ts) versions shared edits. Private edits replace text. Apply corrections immediately, then offer an editable preview. Show scope, history and available rollback across conversation, person, client and agency boundaries.
- [ ] **B3 · Effective access and connections.** [People](../../apps/runtime/src/api/routes-core.ts), [tool grants](../../packages/db/repeatable/15_permissions.sql) and [connections](../../apps/runtime/src/connections.ts) are separate. Show effective reports, detail, query limits, assignment and approval rights per person and client. Explain blockers, mapping, readability, freshness and revocation impact on chats, jobs and briefs.
- [ ] **B4 · Private saved work.** [Save and pin](../../apps/runtime/src/artifacts.ts) preserve a delivered message in its chat. Resolve “save this” without rerunning, clarify ambiguity and index pins privately across chats. Revalidate exact revisions. “Make that a table” stays inline.

### Batch 3

- [ ] **C1 · Report intelligence.** [Discovery](../../packages/mcp/src/discovery.ts) gates reports and [schemas](../../packages/mcp/src/catalog.ts). [Queries](../../packages/mcp/src/query.ts) use one view and ≤500 rows per page. Prefer named reports, compare periods and reconcile exact and unmatched counts. Catalog relationships, permissions, clocks and coverage. A DM label alone cannot prove a first-ever booking.
- [ ] **C2 · Business rules.** [Lead SQL](../../packages/db/repeatable/30_views.sql) selects DM, website or form once per row. [Ads](../../packages/mcp/src/ad-breakdown.ts) separate unmatched and unpriced bookings, report expected USD value and withhold CPL, CAC and booking ROAS on partial spend. [Square](../../packages/db/repeatable/45_square.sql) separates payments and refunds by currency. Let Owners preview, test, publish and restore versioned formulas, units and client exceptions. Preserve historical references.
- [ ] **C3 · Agent management.** [Studio](../../apps/runtime/src/studio.ts) covers templates, instructions, tools, handoffs, run analytics, feedback and restore. [Assignments](../../apps/runtime/src/api/routes-personal.ts) stay separate. Add managed knowledge, workflow editing and a test playground. Reject skills outside current limits on restore or review.
- [ ] **C4 · Artifacts and components.** [Add and refresh](../../apps/runtime/src/artifacts.ts) preserve revisions with [KPIs and breakdowns](../../apps/web/src/components/chat/ReportBlock.tsx), [tables and CSV](../../apps/web/src/components/chat/AnswerTable.tsx), [bars and trends](../../apps/web/src/components/chat/AnswerChart.tsx). Add Run for yesterday and validated funnel, gallery, timeline, insight and action components. Bind export and [drill-down](../../apps/runtime/src/workspace.ts) to verified rows. Reject ambiguous targets and executable UI.

### Batch 4

- [ ] **D1 · Reusable dashboards.** Chat and briefs prefill a [fixed-client layout](../../packages/db/migrations/0009_dashboards.sql). [Reader-specific comparisons](../../apps/runtime/src/briefs.ts) end at the data cutoff. Add reusable layouts, ordered pages, versioned views, saved sorts and zones. Apply grants before ranking. Clear results on client switch and ignore late responses.
- [ ] **D2 · Collaboration.** [Sharing](../../apps/runtime/src/dashboards.ts) requires the creator to be Owner, rechecks both parties and rejects stale audience revisions. Add creator invitations, explicit page editing, conflicts and revocation. Hide restricted titles, filters and thumbnails even from editors.
- [ ] **D3 · Daily operations.** [Agency tickets](../../apps/runtime/src/daily.ts) and [private briefs](../../apps/runtime/src/briefs.ts) run independently. Surface missed syncs, overdue follow-up, creative and upload delays, goal misses and pending approvals. Link evidence to one card per issue across repeated reviews.
- [ ] **D4 · Specialist analysis.** [Analyst](../../hermes/souls/account_analyst.md) can request Meta and Sales [handoffs](../../packages/db/repeatable/40_mcp.sql). Reconcile fatigue, response times, stalled deals and outcomes. Measure impact after changes. Require verified editor → asset → ad → booking IDs. Never attribute by filename.

### Batch 5

- [ ] **E1 · Upload preparation.** [Agent 1](../../packages/db/repeatable/35_uploads.sql) provides a snapshot separate from [local creative work](../../apps/runtime/src/followup.ts). Connect verified tasks through both QC stages. Validate placement, copy, files and assignee. Draft approval cannot authorize upload, activation or budget changes.
- [ ] **E2 · Connector execution.** [Source mappings](../../packages/db/repeatable/25_connections.sql) control reads. [Ad requests](../../apps/runtime/src/gate/simulate.ts) and [group messages](../../apps/runtime/src/api/routes-groups.ts) are simulated. Define shared coverage checks and separate write grants for Meta, GHL workflows, notifications and push. Record intent, deduplication key and receipt. Reconcile uncertain sends before retry. Keep live execution off.
- [ ] **E3 · Reliability.** [Dispatcher](../../apps/runtime/src/dispatcher.ts) orders turns, leases work, checkpoints sessions and bounds retries. [Events](../../apps/runtime/src/events.ts) support replay. Measure first text, completion, failures, handoffs, per-tool cost and accuracy on matched questions. Test concurrent reads, recovery without duplicate effects and session isolation across different client subsets.
- [ ] **E4 · Agency pilots.** [Local sign-in](../../apps/runtime/src/api/routes-core.ts) uses a picker and [Hermes](../../hermes/install.ts) shares one home. Authenticate membership. Isolate DB, source role, secrets, profiles, queues, files, backups, usage and emergency controls. Rehearse restore and deny cross-agency links, streams, jobs and approvals for same-named clients.

## Founder decisions

The [15 confirmed decisions](README.md#direction-confirmed-by-the-founder) appear in guide order. **Open** means the requested behavior is missing. **Partial** indicates an existing subset. **In place** applies only to the stated scope.

| Decision · program | Baseline | Accept | Prevent |
| --- | --- | --- | --- |
| 1. Simple booking count · A1 | Open | Mira reports Mango's count for yesterday in one call, with date, basis and coverage. | No fallback to Meta after Analyst denial. |
| 2. Different named client · B1 | Open | Confirm The Wash, recheck access and carry only the question and filters. | Decline keeps Mango. Ambiguity reveals no hidden client. |
| 3. Evidence missing · C1, D4 | Partial | Return covered bookings and explain missing spend. A covered empty day can show zero. | Never substitute an older day, invent a cause or divide by incomplete totals. |
| 4. Useful answer · B4 | Partial | Meet opens the pinned revision from another chat. Plain text stays a snapshot. | Priya cannot open Meet's private pin, even with Mango access. |
| 5. Relative dates · C4 | Partial | Friday refresh of Monday's “yesterday” repeats Sunday. Run for yesterday creates Thursday's revision. | A failed or incomplete refresh cannot replace Sunday. |
| 6. Correction · B2 | Partial | Separate DM leads now. Offer private memory or an Owner-reviewed suggestion. | Discard leaves preferences unchanged. No automatic team learning. |
| 7. Owner support · A4 | Open | Maya sees layout first, then one audited, read-only chat. | A second chat, old tab or replay after exit reveals no private content. |
| 8. General queries disabled · B3, C1 | In place per specialist | A [standard report](../../packages/mcp/src/reports.ts) still runs with `query_data` disabled. | Block flexible queries and contact lists. Check old detail links and every handoff separately. |
| 9. Admin scope · B3 | In place | Omar can reassign teammates' clients. Group assignments require [Owner delegation](../../apps/runtime/src/api/routes-personal.ts). | Deny self-promotion, changes to the Owner, individual overrides and connection changes. |
| 10. Booking headline · A2 | Partial | Ten created, two now cancelled, eight remaining. | Exclude older bookings cancelled today. Keep cancellation dates and scheduled starts separate. |
| 11. Time zones · A2, C2 | Partial | Label dates in `America/New_York` and UTC side by side, including 23- and 25-hour days. | Never sum overlapping windows or relabel Meta days as agency reporting days. |
| 12. Dashboard preferences · D1, D2 | Open | Remember Meet's booking ranking and campaign page. Share the layout with Priya. | No hidden clients, mixed-currency ranking or silent changes to defaults. |
| 13. Default date rule · D1 | Open | Use the comparison zone requested, then saved zone, then each client's local day. | Ask if unknown. Never infer zone from delivery time or cutoff. |
| 14. Invitations · D2 | Partial | Meet can invite Priya if eligible. Only the Owner can choose everyone eligible. | A stale share dialog cannot restore withdrawn access. |
| 15. Collaboration · D2 | Open | Priya sees the same pages and adds cancellations only after Meet grants editing. | Reject stale or revoked edits and show intervening changes. Editing grants no account access. |

**Unresolved choices** include deletion handling for the new headline, automatic custom exploration and whether shared dashboards allow client switching.

## Operational checks to preserve

Use the [original scenarios](../SPEC.md), [role definitions](../../packages/db/src/seed-data.ts) and [card history](../../apps/runtime/src/cards.ts). Inspect child outcomes even when the parent is done.

| Workflow | Local path and regression check |
| --- | --- |
| Agency review | Trigger the 07:00 [scheduler](../../apps/runtime/src/main.ts) twice. Expect one system-scoped Mother ticket and Analyst child per selected client and local date. A parallel CPL question leaves the audit untouched. Route marketing to Meta and sales issues to Sales. Stop on insufficient evidence. |
| Morning brief | Meet's 09:00 Asia/Kolkata [brief](../../apps/runtime/src/briefs.ts) compares UTC booking periods with optional Meta and Sales sections. Only Meet opens the result. Revoking Sales removes response metrics. Losing client or Analyst access pauses delivery until deliberate resume. No agency ticket or external send. |
| Meta | [Meta Manager](../../hermes/souls/meta_manager.md) checks ad and ad-set spend and last spend date before proposing a pause or budget move. Verify the entity, rationale, expected effect and request ID. No new ads or live changes. |
| Agent 1 | Use [current upload state](../../packages/db/src/workspace.ts), never spend. One `in_queue` task with three files counts once. Separate production, active attention, uploaded and untracked. Require a visible active client, specialist report skill and either Meta or Creative Head reporting access. Reject dated snapshot requests. |
| Creative production | Creative Head → human manager → image prompts or video editor → AI QC → human QC → Meta. [QC failure](../../packages/db/repeatable/40_mcp.sql) returns issues to Image Ads. A pass creates a human task. No image generation or publication. |
| Sales and Liaison | Simulated “junk leads” objection → [Liaison](../../hermes/souls/client_liaison.md) → [Sales](../../hermes/souls/sales_manager.md). [Compare](../../packages/mcp/src/reports.ts) human vs all replies within five minutes, attendance by start date, stale deals and location evidence. Missing location is unknown. Escalate supported marketing findings to Meta. Return client-safe counts only. |
| Safety and watchdog | [Limits](../../apps/runtime/src/gate/limits.ts) → configured review → automatic or human decision → [simulated apply](../../apps/runtime/src/gate/gate.ts). With defaults, 100 → 300/day needs [`all` and client access](../../apps/runtime/src/access.ts). Asha cannot approve. Group requests require a person. The kill switch blocks approval. Overspend can trigger simulated reversal. Missing spend rows yield `no_new_data`. |
| Account Success | [Confirmation](../../packages/db/repeatable/40_mcp.sql) schedules days 3 and 7 by default. [Outcomes](../../packages/db/repeatable/20_private.sql) route improvement to Liaison and poor results to Analyst. Without post-change rows, record `inconclusive_no_data` and stop. |

**Open end-to-end check.** Investigate Mango's last seven days across ads, creatives, leads, bookings, cancellations, Sales and collections. Separate facts, hypotheses, gaps and recommendations. Preserve dates, metrics and grants when previewing the dashboard, morning brief, invitation to Meet and corrective assignments. Cancel before saving or retry only failed steps.

## Evidence and limits

- **261 tests passed at `63fc9a0` with frozen dependencies.** 107 [runtime tests](../../apps/runtime/tests) excluding the live socket suite, 27 MCP tests ([reports](../../packages/mcp/test/reports.test.ts), [creative](../../packages/mcp/test/creative.test.ts), [entities](../../packages/mcp/test/entities.test.ts)) and 127 [web tests](../../apps/web/package.json). Coverage includes [references](../../apps/runtime/tests/workspace.test.ts), [revocation](../../apps/runtime/tests/artifacts.test.ts), [brief redaction](../../apps/runtime/tests/briefs.test.ts), [limits](../../apps/runtime/tests/limits.test.ts) and [skills](../../apps/runtime/tests/studio.test.ts).
- **In-memory observations.** With [PGlite](../../packages/mcp/test/report-fixture.ts) and queries disabled, ten creations with two cancellations returned eight UTC operational bookings. Out-of-scope client, contact list and flexible query calls failed. After a 10:03 UTC report completion, a 10:02 queued card saw zero references and a 10:05 card saw one. Preview listed a synthetic chat title without chat selection.
- **Limits.** No service, persistent DB, profile, provider, browser or live model checks. The [recorded Square probe](../DATA_ACCURACY.md#square-prerequisites-and-checks) lacked source access. Expected prices and won deals cannot establish collections. Verify [Windsor spend](../../packages/db/src/meta-report.ts), GHL freshness and copy age independently.
