# What the agent may know

[Board](index.html) · [Guide index](README.md) · [System flow](architecture.md) · [Incidents](operations.md)

## One access decision, end to end

Suppose Meet may ask the Analyst about Mango and use standard booking reports, but may not query sales messages. “How many bookings?” can use the authorized report. “Why did they fall?” can compare dates and services. If conversation evidence is missing, say exactly that. A handoff must not create a new right. A masked aggregate and a private record are different disclosures.

```mermaid
flowchart TD
    S[Session and actual viewer] --> U{Active user, allowed action?}
    U -->|Yes| A{Agent level and skill?}
    A -->|Yes| C{Client grant within run scope?}
    C -->|Yes| D{Source and account available?}
    D -->|Yes| V[Scoped report or masked data view]
    V --> F{Coverage for the requested dates?}
    F -->|Complete| R[Return figures and units]
    F -->|Partial| P[Label gaps and omit unsupported ratios]
    U -->|No| N[Refuse safely]
    A -->|No| N
    C -->|No| N
    D -->|No| X[Show unavailable where safe]
```

### Current authority

| Area | Owner | Admin | Member |
| --- | --- | --- | --- |
| Identity | Creates and deactivates people, sets authority and grants | Lists teammates excluding Owner, cannot promote self | Local identity picker for development |
| Clients | Manages grants | Can edit other non-Owner teammates’ clients. Management roster does not grant data. | Sees data only within grants |
| Agents | Edits allowed definitions, templates, versions, assignments and individual disabled tools | Inspects. Can change group levels if Owner delegates. | Uses permitted specialists and proposes changes |
| Connections | Enables synced sources and permitted account switches | Inspects inventory | Can use data within effective grants |
| Approvals | Configures limits and who may approve | Only with appropriate separate authority and client grant | Same approval rule |
| Private content | Own chats plus current audited View as exception | Own chats | Own chats |
| Dashboards | May share own layouts with selected eligible users or all eligible people | Private layouts and eligible shared ones | Same |
| Schedules | Manages team schedules. Only the recipient opens a saved report. | Own eligible briefs | Own eligible briefs |

The API checks `can_kill_switch` for Owner authority and `can_admin` for administration. A job title is descriptive. Since `v0.2.0`, [View as](../../apps/runtime/src/api/routes-support.ts) starts with permissions, layout and activity counts. Entry and exit are audited. One eligible chat requires a separate logged read. The read-only snapshot expires after five minutes and excludes linked reports and live updates.

**Access boundaries.** Flexible record queries stay blocked when disabled, even if an enabled standard report can give a count. Admins retain client management, with separate Owner delegation for group assignment. See the [v0.3.0 checks](progress.md#batch-b-at-5984e27) for the B3 permission and connection summaries.

**Dashboard changes for implementation.** Any creator can share their own dashboard with selected teammates. Only the Owner can choose everyone eligible. Viewing and editing a shared page are distinct grants. Neither grant expands access to clients, tools or private chats. The existing implementation in the table above still limits sharing to the Owner.

[HTTP identity](../../apps/runtime/src/api/http.ts) · [role and session routes](../../apps/runtime/src/api/routes-core.ts) · [persona and overrides](../../apps/runtime/src/api/routes-personal.ts) · [approvals](../../apps/runtime/src/access.ts) · [directory and versions](../../apps/runtime/src/studio.ts) · [settings sections](../../apps/web/src/components/settings/navigation.ts)

## How PostgreSQL represents the workspace

Names below are for Agents. Platform remains the upstream owner of the client and connected accounts. The current Agents user picker and grants are separate from Platform authentication.

| Responsibility | Stored relationships |
| --- | --- |
| Identity and preference | `app.app_user` stores active state, authority, approval power and current persona. `app.owner_options` holds shared access revision and Admin delegation. |
| Client permissions | `app.client_roster` maps Platform client IDs. `app.user_client_access` joins a person to permitted clients. |
| Skills | `app.user_agent_access` sets group levels 0 none, 1 ask, 2 ask and assign. `app.specialist_access` can override a level and disable tools for one person. A custom agent requires explicit assignment for a regular user. |
| Agents | `app.agent`, `app.agent_tool`, `app.handoff_rule` define available agents, tools and transfers. `app.agent_revision` and `app.agent_suggestion` record shared history. |
| Business sources | `app.source_connection` and `app.source_account_access` narrow enabled inventory. `app.optional_source_connection` handles Square separately. |
| Chat | `app.conversation` owns messages and has a user. Each run reads the access-checked conversation through `app_private.conversation_turns`; no session is resumed and `app.agent_session` is unused. |
| Work | `app.card` stores assignment, acting user, client scope, parent and root, status, attempt count and lease. `app.run` holds attempts. `app.run_event` and `app.card_event` support replay and inspection. `app.run_token` holds the credential hash and expiry. |
| Outputs | `app.artifact_view` references an original message, selected answer and successful report event numbers. `app.dashboard` holds client, period, focus, revision and audience. `app.brief` schedules private `app.brief_report` results. |
| Governance | `app.change_request`, `app.approval`, `app.watchdog_check`, `app.simulated_entity_state`, `app.audit_log` record decisions, simulated effects and evidence. |

[Schema migrations](../../packages/db/migrations) · [agent levels and visibility](../../packages/db/repeatable/15_permissions.sql) · [scope and masking](../../packages/db/repeatable/20_private.sql) · [connection inventory](../../packages/db/repeatable/25_connections.sql) · [database grants](../../packages/db/repeatable/90_grants.sql)

### What “table permission” currently means

- The API role can write application records. It sets the acting identity and scope for scoped reads. The MCP role uses a transaction-local run token and cannot read raw application or source tables directly. Authorization combines restricted database roles, checked functions, application validation and scoped SQL views. It is not a general SQL console or a single PostgreSQL row security switch.
- A permitted tool can still be broad. The existing tool grants do not constitute independently configurable per-person permissions for every dataset, metric and column. Several specialists have the generic report and query skills. Removing the Sales Manager alone does not establish that a person cannot get sales data via another agent. Test the same request through chat, specialist, saved result, dashboard and brief.
- `describe_data` lists permitted report and catalog choices and source coverage. `report` runs fixed, named reports. `query_data` supports a validated single catalog view, selected columns, filters, groups, aggregates and ordered pagination. It caps pages at 500 rows and bounds output. Messages require a client and a bounded date range. An unsupported join needs a reviewed new report or view.
- Client access is the current grant intersected with the permitted run scope. A transfer also needs an allowed route and recipient. A change can invalidate queued work, pause a schedule or hide an entire conversation. Restoring a client does not automatically resume a paused brief. Tool removal can block new reads without erasing old prose.
- **Design proposal** — Use one capability decision for a person, client, operation, dataset and detail level across all readers. Give the coordinator a narrow standard-report path that requires the same effective access as the underlying operation. Separate summary, masked detail, flexible query, export, proposal and approval. Never encode these rights in a model prompt.

[Catalog](../../packages/mcp/src/catalog.ts) · [discovery](../../packages/mcp/src/discovery.ts) · [query rules](../../packages/mcp/src/query.ts) · [tool checks](../../packages/db/repeatable/40_mcp.sql) · [brief and dashboard checks](../../apps/runtime/src/briefs.ts)

## Synced data first

```mermaid
flowchart LR
    W[Windsor ads] --> P[Platform sync and stored records]
    G[GHL changes and booking events] --> P
    S[Square locations and ledger] --> P
    P -->|Separate refresh| X[Local protected copy]
    X -->|Read-only foreign tables| V[Scoped Agents views]
    V --> Q[Permitted report or query]
    Q --> C[Chat and connected records]
    V --> D[Brief and dashboard readers]
```

Use existing reporting logic and perform aggregation in the database. Do not have the model download rows to recount every booking or call Windsor or GHL for an ordinary question. Refreshing a dashboard re-reads stored data. A provider refresh is a different operation.

**Four dates can differ.** Capture the requested business period, source reporting clock, latest successful collection by client and provider, and timestamp of the copy being queried. If a timestamp is unavailable say so.

- The locally cached Platform reference `22600e6` schedules eligible Windsor and GHL work every 15 minutes, with separate provider eligibility and exclusions for in-flight work. The older Platform checkout `d0f4c09` has an hourly scheduler. This is version evidence from `workers/agencySync/src/workerRunner.ts`, not verification of the deployed worker. A separate manual refresh cooldown also exists. Creative assets have their own refresh gate. GHL booking events can arrive separately.
- Agents uses [foreign mappings](../../packages/db/repeatable/10_src.sql) and [scoped views](../../packages/db/repeatable/30_views.sql). The local copy has independent freshness. The [initial seed](../../packages/db/src/cli/seed.ts) sets a global maximum ad date and selects up to 50 active visible clients based on prior Meta spend. This roster is not a ranking for yesterday. The local setting observed on Dec 13 was **Dec 11, 2026**. A one-day dashboard ending at that cutoff cannot be labeled Dec 12.
- [Meta evidence](../../packages/db/src/meta-report.ts) checks Windsor spend accounts using a conservative end-day boundary. Form sync alone cannot certify spend. GHL connection coverage by itself cannot certify collection through yesterday. Map the per-client checkpoints and copy time before making a freshness promise.
- [Source controls](../../apps/runtime/src/connections.ts) change local visibility of synced records. They do not create an OAuth connection or grant missing upstream privileges. Square was enabled but unreadable in the local read check. [Prerequisites](../DATA_ACCURACY.md#square-prerequisites-and-checks) list the four mapped column sets. No source permission changed.

### Which question maps to which result?

**Booking decision, 13 December 2026.** Count distinct, non-deleted appointments created during the requested local day. Include cancellations in that headline and show how many of the same appointments are currently cancelled. Show deleted appointments separately. The new `booking_counts` report uses this rule. For historical comparisons, `booking_breakdown` retains the older UTC series that excludes cancellations.

| Ask | Preferred source | Guard against |
| --- | --- | --- |
| How many bookings did Mango get? | `booking_counts`, distinct GHL creations by day including cancellations and excluding deletions | Counting appointment start dates, or calling an incomplete day zero |
| Who attended? | `appointment_outcomes` by scheduled start | Treating created and scheduled dates as interchangeable |
| How many Meta leads? | Windsor performance by reporting day. Count DM conversations, website leads or instant forms once per row. | Adding multiple counters for the same row or treating GHL contacts as the same metric |
| Which campaigns or ads drove bookings? | `ad_breakdown` with explicit level, dates and statuses. Match owned entities at that level. | Requiring an ad match for a campaign, double counting, hiding unallocated bookings, or silently changing statuses |
| Which creative worked? | `creative_performance` uses individual ads. Reused asset grouping needs a dependable asset key. | Treating a task or filename as a proven attribution key |
| Was the ad uploaded? | `creative_uploads` reads current Agent 1 task and queue state | Inferring pending uploads from spend or an old chat conclusion |
| What is this worth? | Structured appointment price and unpriced count. Campaign view uses Agency booking creation days and defaults to all six statuses. | Calling booking value collected revenue or dividing incompatible currencies |
| How much was collected? | `square_payments` by permitted production location, local dates and currency. Completed payments less completed refunds. | Attributing receipts to ads without a verified join or treating unavailable access as zero |
| Why did performance change? | Start with permitted evidence. Use `lead_sources`, `speed_to_lead` or `lead_quality` where supported. | Claiming causation from a correlation, reporting unavailable evidence as an absence of leads |

For implementation details use [MCP reports](../../packages/mcp/src/reports.ts), [ad breakdown](../../packages/mcp/src/ad-breakdown.ts), [Square reads](../../packages/db/repeatable/45_square.sql) and [reconciliation notes](../DATA_ACCURACY.md).
