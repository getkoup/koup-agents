# Connected reports

## What you see

Chat leads with a written answer. A greeting, clarification or request for a single number can stay in the conversation. For a report, select **Open report** to work beside the chat. All inline artifacts shrink to buttons while the panel is open. Use **+** to open another answer from this conversation. Switching tabs keeps the conversation in place.

| Action | What the modal shows |
| --- | --- |
| Select **View** on a campaign, ad set or ad | That entity, its settings, parent references and period performance. Related metrics appear only when the row has them. |
| Select a **Bookings** count | Matching GHL appointments. Expand one for its service, date, status, expected value and allowed contact attributes. |
| Select a **Leads** count on an ad | Form submissions linked to that ad. Meta can include conversations in its total, so the number of individual forms can differ. |
| Select **Leads** on a GHL source report or **View** on a contact | GHL contacts, source, tags, approximate location, first touch and available booking information. |
| Select **Pending upload → View** | Current Agent 1 tasks. Expand one for its variation, offer, upload state, verification and linked assignments. |
| Select **View** on a plain table or saved brief | The fields supplied for that row. A matching records list requires an identifiable source and supported filters. |

The modal puts linked records first. **Original row** preserves every displayed field. Where the app cannot verify the requested scope, it leaves the row available without guessing a broader list. Tables, charts and KPI cards read current authorized data when opened. Earlier written answers remain saved. For an older upload answer based on ad activity, **Original text** preserves the historical explanation separately.

## How it works

```mermaid
flowchart LR
  Q[Question] --> A[Personal agent]
  A --> T[Written answer]
  A --> S[Permitted specialist]
  S --> R[Successful report call]
  R --> V[Verified report reference]
  T --> C[Chat]
  V --> U[Shared React components]
  U --> C
  U --> P[Artifact panel]
  C --> M[View or metric]
  P --> M
  M --> G[Check viewer, client, tool and scope]
  G --> D[Read masked rows]
  D --> F[Record modal]
```

1. The coordinator gives a permitted specialist the client, requested metric and relevant prior report reference.
2. The specialist uses the existing report skill. The server validates the request. A completed, successful tool event in a successful run identifies the client and original dates.
3. Koup renders trusted components for the selected report. The model can choose the report and grouping. It cannot supply SQL, HTML, JavaScript or arbitrary API routes.
4. The report API validates conversation ownership, current tool and client access, then reads scoped data. It checks access again before returning. Each View action fetches a bounded page. Contact details stay outside the model's report result.
5. To update a report, the specialist sends the prior report number as `update_of`. Replay applies the new component to the original artifact only in that conversation for the same client. The earlier text and evidence remain intact.

| Request | Source | Available dimensions |
| --- | --- | --- |
| `creative_uploads` | Agent 1 creative tasks, current upload handoffs, offers and linked assignments | Stage, variation, offer |
| `booking_breakdown` | GHL appointments created during the inclusive UTC period, excluding deleted and cancelled records | Source, service, status, day |
| `record_list` | Individual Meta forms, GHL contacts, campaigns, ad sets or ads | Entity and date range. An advertising entity can exist without activity in the period. |
| `ad_breakdown` | Meta metrics and exact matches at the requested level | Campaign, ad set or ad |
| `lead_sources` | GHL contacts and appointments grouped by contact source | Source as recorded in GHL |
| `creative_performance` | Advanced Analytics Meta spend and exact ad matches | Ad, date range and selected appointment statuses |

Upload statuses are mutually exclusive. Pending means a completed creative with an active in-queue job and no invalidated current handoff. Only active jobs can need attention. When verification clears a flagged job, Agent 1 leaves its earlier stage in the history and deactivates the job. The report counts these verified jobs as uploaded. Production covers unfinished tasks. No active upload job covers completed work outside the tracker. Only the current queue is available.

DM is a subset of bookings. The source labels DM, DM lead and Direct message are matched after trimming and lowercasing. Missing sources stay separate. Booking value sums structured prices in USD. It does not establish cash collected. The creative table has its own dates and status selection and initially includes cancellations.

## Maintaining the UI

Start with the [report tool](../packages/mcp/src/schemas.ts) and [shared types](../packages/contracts/src/entities.ts). A new report needs a bounded, client-scoped reader, a typed result and a matching tool handler. The [event reader](../apps/runtime/src/report-events.ts) pairs successful calls before the [records API](../apps/runtime/src/workspace.ts) accepts their references. Keep the report's date, status, attribution and grouping rules identical in the aggregate and detail queries.

[The artifact model](../apps/web/src/components/chat/workspaceModel.ts) attaches the evidence to the answer and tracks revisions. [ReportBlock](../apps/web/src/components/chat/ReportBlock.tsx) supplies the shared KPI cards and breakdowns. [AnswerTable](../apps/web/src/components/chat/AnswerTable.tsx) handles sorting, charts and modals in both chat and the side panel. [Row matching](../apps/web/src/components/chat/rowTargets.ts) maps a selected column and row to a permitted filter. [Record views](../apps/web/src/components/chat/SourceRecords.tsx) handle paging and expansion.

Add tests for one exact match, duplicate names, a compound row, revoked access, and a later edit that changes the dates. Verify the aggregate against all pages. Update the [specialist prompt](../apps/runtime/src/prompt.ts) so the agent can choose the new tool and explain what the result means. Keep presentation code in the app.

## Access and operations

Koup Agents uses its local client and specialist grants. Agent 1 reporting requires the active specialist's report skill and the requesting person's reporting access to Meta Manager or Creative Head. It excludes hidden and inactive clients. This read-only report does not confer Platform editor permissions or expose the editor directory, identity fields or file links. GHL records require the original specialist's query skill and full active GHL coverage. The contact reference is pseudonymous. Its permitted attributes include source, tags, locality, creation time and first-touch ad references.

The local schema change is additive. The repeatable SQL installs nine foreign table definitions and restricted functions on the Agents database. The protected copy stays read-only. Use the existing local migration and source verification flow for a new installation. Restoring the earlier app code leaves those unused definitions in place.

Owners can open Agents, select a specialist or personal coordinator, and inspect recent work, seven-day run performance and the 14-day chart. Cancelled runs do not enter the success rate. Chat and the activity panel give plain-language updates. Private work remains redacted.
