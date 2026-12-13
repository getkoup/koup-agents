# Koup Agents · implementation program

[Decisions](README.md) · [Delivery board](../PROJECT_BOARD.md) · [Acceptance examples](roadmap.md) · [Operating guide](operations.md)

## Product intent

A person asks in everyday language. Mira answers simple questions, reads an authorized calculation from synchronized data, or coordinates an investigation. The requesting person's client, specialist, skill, source and action permissions stay in force through every handoff. The agent can discover and aggregate permitted records when flexible queries are enabled and a standard report cannot answer. Confirm changes of selected client. Never use another agent to get around a denial.

**Reference scenario.** Investigate Mango's last seven days across ads, creatives, leads, bookings, cancellations, sales follow-up and collected revenue. Reconcile coverage. Separate observed evidence, hypotheses, missing data and recommended actions. Continue with “Make this a dashboard, send me a morning brief, share with Meet and assign the corrective work.” Keep the client, dates, selected metrics and approval boundaries. Show a preview of changes and recipients. Support cancellation, partial failures and recovery without duplicating work.

**Preserve operations.** Keep the existing coordinator, Analyst, Meta, Sales, creative team and QC, Liaison, Safety, Account Success, cards, approvals, daily tickets, scheduled briefs, watchdog and day 3 and 7 checks. Reporting improvements cannot publish ads, change a budget, grant a skill or send an external message. Real writes require separately configured execution, authorization and receipts. Until then present simulated effects explicitly.

## Release sequence

At most four implementation tracks in flight. One independent Astra tracker compares the actual changes and test evidence with these requirements after each batch. Feature owners use separate T3 worktrees. The integrator resolves overlap, verifies the combined target, obtains independent review and records local versions on main. A task in this list has no implied completion status. Check the delivery board.

| Batch | Feature | Acceptance |
| --- | --- | --- |
| 1 | A1 · Everyday intelligence | Mira answers everyday questions without a business lookup. A narrow authorized booking report can run directly. Investigations still route to the Analyst. Access, safety, skills and tool histories remain authoritative. |
| 1 | A2 · Booking facts | All newly created bookings, cancellations from that group and remaining totals by local calendar day. Explicit time zones, daylight saving boundaries and coverage labels. Preserve the existing UTC operational definition. |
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

Record the local commit range and version tag, exact behavior, automated and manual evidence, limitations, schema and profile dependencies, rollback instructions and next work. A prompt alone is insufficient evidence of an enforced rule. Verify direct and denied paths, comparisons, stale and genuinely empty sources, role changes and historical references. App UI changes require visual evidence and user smoke. Local version tags preserve code, not database snapshots, secrets, running processes or provider state. Keep releases local unless explicitly authorized otherwise.
