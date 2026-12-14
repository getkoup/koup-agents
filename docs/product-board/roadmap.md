# Product backlog and acceptance examples

[Open the board](index.html) · [Founder decisions](README.md) · [Implementation map](architecture.md) · [Data rules](access-and-data.md) · [Incident guide](operations.md)

These examples cover behavior through [v0.3.12](progress.md#shared-chat-workflows) and planned work. The unreleased Mira build replaces shared chat workflows and Owner reporting defaults with [business rules](../MIRA.md#business-rules-and-client-overrides). Check the [delivery record](../PROJECT_BOARD.md) for status. Ship one small, reversible change at a time.

## First priority · a useful conversation

**13 December 2026 · [#6 Released](https://github.com/getkoup/koup-agents/issues/6).** [Shared chat workflows](program.md#shared-chat-workflows) let the Owner teach Mira and the Account Analyst how to answer a matching question. The steps guide the answer within existing permissions. A client override applies only when that client is explicitly selected.

**13 December 2026 · [#5 Released](https://github.com/getkoup/koup-agents/issues/5).** [Owner teaching](program.md#product-intent) covers report order, separate permitted Square collections and a DM booking subset. It leaves calculations, grants and private preferences unchanged. General skill editing remains outside this release.

### 1. Everyday replies and direct reports

**Released in `v0.2.0`.** The runtime prompt and Mother instructions (now the [prompt layers](../MIRA.md#prompt-layers-and-the-fixed-core)) let Mira answer ordinary questions without tools and use [booking counts](../../packages/mcp/src/reports.ts) directly for one authorized client. The report counts non-deleted creations in the stated time zone, with cancellations and remaining bookings from that group. Deletions appear separately. The UTC operational series still excludes cancellations. Investigations go to the Analyst.

**13 December 2026 · #3 Testing. Live validation pending.** Carry [booking comparisons](progress.md#booking-comparisons) into campaign follow-ups under the person’s current [tool grants](../../packages/db/src/seed-data.ts) and client scope. Keep discovery and flexible queries independent. If permission was withdrawn or data is incomplete, stop or qualify the result. Use the [same scenario](program.md#first-acceptance-scenario) for #4 reporting parity.

```mermaid
flowchart TD
    In[User message] --> Need{Client data needed?}
    Need -->|No| Reply[Answer in ordinary chat]
    Need -->|Yes| Scope[Resolve allowed client and requested dates]
    Scope --> Switch{Change selected client?}
    Switch -->|Yes| Confirm[Ask before switching]
    Confirm -->|Confirmed| Check
    Confirm -->|Declined| Keep[Keep previous scope]
    Switch -->|No| Check[Recheck person, report, source and coverage]
    Check -->|Simple permitted read| Read[Execute approved report]
    Check -->|Investigation| Analyst[Ask Analyst with bounded context]
    Check -->|No evidence| Explain[Give safe limitation]
    Analyst --> Tools[Use only allowed reports, views and handoffs]
    Read --> Answer[Answer with dates and evidence]
    Tools --> Answer
    Answer --> Save{Explicit save request?}
    Save -->|Yes| Artifact[Create private artifact]
    Save -->|No| Inline[Keep in chat]
```

| Try this | Expected result | Failure to prevent |
| --- | --- | --- |
| “What is 2 + 2?” | “4.” No client selection, specialist, tool read of business data or artifact. | Every conversational request starts an investigation. |
| “How many bookings did Mango get yesterday?” | A number if the day is covered, exact dates, basis and a short coverage note. One standard report if eligible. | Replacing yesterday with the last date in the copy without saying so. |
| “Why did bookings fall?” | Analyst breaks down available evidence, names missing evidence and separates observations from guesses. | Claiming that slow replies caused a drop without sales conversation access. |
| “Which contacts?” when flexible queries are off | Only permitted standard aggregates. Explain that individual records require additional permission. | Reading records through another specialist, historical link or generated detail table. |
| “How much money came in?” | Verified collections by currency where supported. Offer booking value separately if available. | Using booking price or won opportunity value as cash. |

Measure end-to-end completion, first visible answer, number of handoffs, tool round trips and correctness by request class. Compare like-for-like seeded questions before attributing any time savings. Include the human check that a straightforward answer actually feels straightforward.

#### When a question has no standard report

For “Which days had the most first-time bookings from DM?”, check the [available data](../../packages/mcp/src/discovery.ts) and the meaning of each field before promising a result. A DM source label is evidence about the booking source. It cannot establish that this is someone's first booking.

1. Prefer approved aggregates for each known metric. Check whether identity, history coverage, client scope and the definition of first-time are sufficient.
2. If the query skill is disabled, stop at enabled standard reports. Give any supported totals and name the missing measure.
3. When flexible reads are allowed, use bounded filters and grouping over the permitted view. If separate datasets need a join or incomplete history prevents a first-ever claim, propose a reviewed named report or explicitly narrower question. Do not match identities by guessing from masked labels.
4. Keep raw records out of ordinary chat when aggregate evidence is enough. Record the successful report, period, fields, coverage and units needed for an authorized follow-up. Whether custom exploration starts automatically is still open.

### 2. Follow-ups that preserve intent

A turn needs the original request, selected client IDs, resolved period and timezone, breakdown, statuses, last verified report references and any pending clarification. Carry only the fields needed for the follow-up. Recheck every grant when resolving the next turn. Model session memory alone cannot guarantee continuity.

- **Correction.** “Compare campaigns, bookings and spend Dec 9–11 for Mangoo.” → “Mango Hand Car Wash.” Keep the requested dates, campaign level and measures. Resolve an allowed match or ask a short clarification. Handle a specialist reply, a paraphrased refusal and a queued correction. Current [clarification](../../apps/runtime/src/clarification.ts) depends on message order and wording.
- **Switch.** With Mango selected, “Do the same for The Wash” asks for confirmation before changing the client. Declining keeps Mango selected. Accepting rechecks the target and carries only the question and filters. If names are ambiguous, offer only eligible choices.
- **Queue.** “Add revenue” arriving before the campaign result should bind to the intended completed turn. Resolve references from [report history](../../apps/runtime/src/report-events.ts) after the predecessor finishes, excluding unrelated parallel work. In Batch B, check that replies and denials follow their questions even when timestamps tie or the clock moves backwards.
- **Plain formatting.** “Make that a table” uses authorized evidence already available, without inventing data or saving an artifact. Ordinary Markdown tables remain readable and static on phones.
- **Direct chat.** In Batch B, check that the [picker](../../apps/web/src/components/chat/ChatView.tsx) shows the pinned specialist and offers a new chat for a different specialist. The [send route](../../apps/runtime/src/api/routes-chat.ts) must preserve the original chat’s assignment.
- **Revocation.** Keep general chat independent of client records when feasible. Preserve the existing conservative conversation guard until a turn and all its dependencies can be proved safe independently. Hiding one cell never sanitizes a free-text summary.

### 3. Save, pin, refresh and coach

| Request | Proposed behavior | Check |
| --- | --- | --- |
| “Save this” | Resolve the last eligible delivered answer, confirm ambiguity and reuse the same promotion path as the button. | No extra model run and no changed numbers. A standalone text answer stays a snapshot. |
| “Pin this” | Keep the artifact in its original conversation and index it in a private library. | Open from another conversation under the same identity. No copy of private content in a global cache. Another user cannot open the link. |
| “Refresh it” | With an unambiguous connected view, recheck original client, dates, dimensions, filters and grants. | Friday refreshes Sunday for a Monday “yesterday” view. A separate Run for yesterday action creates Thursday’s revision. A failed refresh preserves the last eligible version. |
| “Add campaign spend” | Append a verified view to the same artifact timeline. | Keep unrelated periods, pin state and evidence for older views. If the result is partial, explain the gap in chat. |
| “Always separate DM leads” | Apply the correction to the current response. Offer a private preference or a named team suggestion with an editable preview. | No automatic permission change. Only an accepted Owner review changes the shared rule. Display the effective scope, review note and applicable restore path. |

Keep the side panel optional. Show a takeaway in chat. Reserve drill-down for verified dimensions matching a specific source, row and period. A saved answer is private. Sharing a dashboard should carry validated layout parameters only. See [artifact implementation](../ARTIFACTS.md) and [agent setup](../AGENT_SETTINGS.md).

### 4. Access, Settings and connected apps

Check Batch B’s [access summary](../../apps/web/src/components/settings/AccessSummary.tsx) against actual permissions for one person and client. Verify available reports, query access, specialist grants, limits, assignment authority and approval power. Show what a proposed edit would hide, pause or cancel. Present job title separately from authority.

| Actor | Proposed check |
| --- | --- |
| Owner helping a teammate | Default preview exposes layout and permission decisions. Reading one chat requires a distinct authorized, audited action with the chat identity. Check direct links, search results, previews, artifacts and streams too. Exit clears scoped state. |
| Admin reassigning Mango | Can change eligible teammates’ client grants. Group assignment needs separate Owner delegation. Cannot change their own privileges or connections. |
| Member without general queries | Can still run eligible standard reports. A source, detail link or agent handoff cannot expand access. |
| Owner inspecting a connector | Sees whether the underlying account is mapped, enabled and readable, when evidence last arrived and what will be affected by disabling it. |
| Member seeing a missing number | Gets a useful explanation without restricted identities or credentials. Other authorized data remains usable. |

### 5. One definition for booking value and collected money

**13 December 2026 · #4 Testing. Live validation pending.** The [pinned Platform fixtures](progress.md#platform-fixture-evidence) extend [synthetic reconciliation](progress.md#analyst-evidence). For campaign comparisons, the target is Advanced Analytics booking value from structured USD prices across the selected statuses. Keep it separate from expected sales commissions on confirmed or showed bookings and from Square collections. See the [versioned definitions](../../packages/mcp/src/money.ts). Live parity remains open. Only the Platform owner can authorize Platform changes.

**Current evidence.** A permitted appointments query can show service and category even when price is unavailable. It cannot explain a failed parse or verify a vehicle or deposit. An exact campaign match identifies the stored winner. Agents cannot tell whether another channel also had a signal. Conflicting stored IDs at the same level stay unallocated.

**Open difference.** The schema permits a structured booking with null cents. In the [synthetic 2025 case](progress.md#sales-and-booking-evidence), neither side adds value. Agents counts the price as unknown and Advanced Analytics excludes it from price review. At Platform `22600e62`, `salesCommissionsV2.ts` requires a unique valid price, including a genuine $0. `analyticsMatchingSync.ts` writes status and price together and starts at creations on 1 January 2026. The read-only trace found no current sync path for this case. Historical, out-of-band and live prevalence remain unknown.

**Decision, 13 December 2026.** Platform owns one versioned business definition for booking value, expected revenue, verified collections and booking-to-ad attribution. Every authorized surface, Mira included, reuses the Platform booking note parser and attribution rules. Koup Agents keeps no second copy of them. Booking-derived value and verified collections stay separate measures, each reported with its source and coverage. Never add overlapping measures together. Never show missing data as zero. Never call either measure total revenue. Every answer can show permission-checked evidence for the metric, the record and the match. State confidence with observable labels such as exact, inferred, signal and unmatched. Do not invent a score.

**Today.** The [Advanced Analytics reporting audit](../../output/pdf/advanced-analytics-reporting-audit.pdf) is a static source review of both repositories. It ran no query, test or build. It did not verify live data, completeness or which Platform revision is deployed. Agents already reads Platform's stored price and exact matches through [read-only views](../../packages/db/repeatable/30_views.sql), then applies its own read rules. The [ad breakdown](../../packages/mcp/src/ad-breakdown.ts) counts all six statuses on Agency-timezone days. The [booking breakdown](../../packages/mcp/src/reports.ts) excludes cancellations on UTC days. Platform's first-message DM credit, the car and deposit notes, the parse status and the match evidence text are not available to Agents.

Owner track names the [program](program.md) batch. Platform-side fixes are listed in the audit and need a separate Platform decision.

| Priority | Planned item | Acceptance check | Owner track |
| --- | --- | --- | --- |
| P0 | Name the measures the same way everywhere | Booking value, Expected revenue and Square collected are the only money labels in answers and discovery text. Unqualified revenue and total revenue are not used. | C2 · Business rules |
| P0 | Definition manifest, version 1 | One versioned document records the parser, price, date, status, deleted, currency and attribution rules. Each money report returns the version it applied. | C2 · Business rules |
| P0 | Parity tests on synthetic fixtures | Parsed fields, booking value, unpriced count, status policy, day boundary, duplicates and exact matches equal Platform's. Each remaining difference is a named reconciling item. | C1 · Report intelligence |
| P1 | Evidence on every money and booking report | Reports return the measure, basis, counts, coverage per source and permission-checked record and match evidence. A person scoped to one client is denied another client's evidence through reports, discovery, queries, artifacts and follow-ups. | C1 · Report intelligence, C4 · Artifacts and components |
| P1 | Expose the missing booking evidence fields | Car, deposit note, parse status, review reasons, evidence text, conflict and first touch are readable through masked views after the source read grant is approved. | C1 · Report intelligence, B3 · Effective access and connections |
| P1 | One booking clock per measure | The UTC series that excludes cancellations is labelled as a different measure, or is aligned with the Agency-timezone measure. | A2 · Booking facts |
| P1 | First-message DM credit | Agents shows Platform's inferred credit labelled as inferred, or says plainly that it is unavailable. The rule is not re-implemented. | C1 · Report intelligence, Platform decision |
| P1 | Square read access and scope | The read role can reach the Square tables, or the answer says access is missing. Partial coverage is stated. An empty period is never shown as zero collected. | B3 · Effective access and connections, C2 · Business rules |

Still open for the founder: the default status set for booking value, where the definition lives, whether return on ad spend is withheld when many bookings are unpriced, and how sandbox Square data is treated. The audit lists the options.

## Second priority · one layout across clients

Start with one private dashboard template. Save the question, named widget type, metric definition, date rule, filters and display order. Bind the selected client and effective viewer at read time. Never store an Owner’s privileged result in a shared layout. Keep existing fixed-client dashboards working.

1. Resolve the chosen day and show exact dates and source clocks. Check Windsor, GHL and copy freshness independently. Disclose mismatched periods. For time-zone comparisons, convert each pair of consecutive local midnights to UTC before counting creation events. Use named IANA zones and half-open intervals, including 23-hour and 25-hour days. Daily ad totals cannot be repartitioned by changing a label. Never sum overlapping time-zone comparisons.
2. Show Meta’s counted DM, website and form leads. Offer campaign totals, individual ads and service bookings. Separate uploaded tasks, reused creative assets and individual ads.
3. Lead with every booking created in the selected period. Show how many of those bookings were cancelled, how many remain, and the timestamp of the status check. Track cancellations made during the period as a separate question. Keep exact attribution and unmatched bookings distinct. Include unpriced counts and currency. Suppress ratios when spend or denominator is incomplete.
4. On client switch, clear prior results immediately, cancel or ignore late responses and revalidate the viewer. Check partial access, no allowed clients, disabled source and inactive client.
5. Add portfolio ranking only after single-client rules reconcile. Let the user ask Mira to rank by any permitted metric and remember that view's preference. Apply grants before ranking. Disclose missing goals and stale periods, and keep unlike currencies apart. Test Owner, Admin, read-only preview and member separately.
6. Save a dashboard as an ordered set of pages. Each page contains named views with filters, visible measures, sort order and report version. Let the user request changes to a view, page or entire dashboard without accidentally rewriting the others. Preview the affected scope and retain a restorable revision.
7. Support direct sharing with selected teammates by any creator. Reserve the everyone-eligible audience for the Owner. Verify the audience, each page’s reports and current client grants on open, refresh and drill-down. Verify revocation after sharing and a stale share dialog in a second tab. A private pin must never become a public report.

### Meet and Priya working on one dashboard

Meet asks Mira to rank his portfolio by new bookings and add a campaign page. Priya accepts a direct invitation. Both follow the same saved pages. An explicit edit grant from Meet lets Priya add a cancellations view. Before that grant she can only view. Saving requires the current revision and another permission check. If both edit the same page, show the intervening change before accepting a replacement. Removing edit access while a draft is open must prevent the save.

Use the requested zone for an explicit comparison. Otherwise use the saved dashboard zone, falling back to each client’s local day. With no reliable client timezone, ask for one before reporting a local day. A shared rule can resolve to different UTC intervals for Mango and The Wash. Changing a view for one question should only update the saved default when the user asks.

Test a person who can edit the layout but cannot see one of its underlying clients. No field name, thumbnail, embedded sample, saved filter value or generated title should expose restricted data. Editing the dashboard never grants the right to edit a connected account. Clarify whether shared dashboards allow switching clients or are fixed to the original client before implementing that part.

See [dashboard code](../../apps/runtime/src/dashboards.ts) and [reader-specific reporting](../../apps/runtime/src/briefs.ts). The interactive dashboard in this guide uses synthetic data.

## Later · an agency pilot

Begin with isolated deployments and a verified identity provider. Prove separation across application state, Hermes sessions, data, attachments, links, schedules, recovery, approvals and support access. Add one connector using the [operating guide](operations.md) before committing to a shared hosting model.

## Definition of done for each implementation

Record the behavior, responsible module, permission implications, rollback path, tests and reviewer in the [delivery record](progress.md). Include a positive case and a denied case using different people. Record Fable’s delegated desktop and phone checks for accessibility, layout and workflows against the exact build. Update this guide when behavior moves from proposal to implemented.
