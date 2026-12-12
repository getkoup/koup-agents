# Connected reports

## What you see

Open a report in chat or in the artifact panel. Select **Ad tasks** for the current Agent 1 snapshot. Select **Bookings** on a dated report for GHL records. The final **View** column opens the relevant group. Each appointment or task has its own View action. **All tasks** and **All bookings** include every page. Plain Markdown tables retain every displayed field, even when no reliable database link exists.

The source cards use current data. Saved text stays available as the original answer. Editing a report layout does not write to Agent 1, GHL or Meta. A completed ad task does not establish delivery or spend.

## How it works

1. The coordinator gives a permitted specialist the client, requested metric and relevant prior report reference.
2. The specialist uses the existing report skill. The server validates the request. A completed, successful tool event in a successful run identifies the client and original dates.
3. Koup renders trusted components for the selected report. The model can choose the report and grouping. It cannot supply SQL, HTML, JavaScript or arbitrary API routes.
4. The report API validates conversation ownership, current tool and client access, then reads scoped data. It checks access again before returning. Each View action fetches a bounded page. Contact details stay outside the model's report result.
5. To update a report, the specialist sends the prior report number as `update_of`. Replay applies the new component to the original artifact only in that conversation for the same client. The earlier text and evidence remain intact.

| Request | Source | Available dimensions |
| --- | --- | --- |
| `creative_uploads` | Agent 1 creative tasks, current upload handoffs, offers and linked assignments | Stage, variation, offer |
| `booking_breakdown` | GHL appointments created during the inclusive UTC period, excluding deleted and cancelled records | Source, service, status, day |
| `creative_performance` | Advanced Analytics Meta spend and exact ad matches | Ad, date range and selected appointment statuses |

Upload statuses are mutually exclusive. Pending means a completed creative with an active in-queue job and no invalidated current handoff. Only active jobs can need attention. When verification clears a flagged job, Agent 1 leaves its earlier stage in the history and deactivates the job. The report counts these verified jobs as uploaded. Production covers unfinished tasks. No active upload job covers completed work outside the tracker. Only the current queue is available.

DM is a subset of bookings. The source labels DM, DM lead and Direct message are matched after trimming and lowercasing. Missing sources stay separate. Booking value sums structured prices in USD. It does not establish cash collected. The creative table has its own dates and status selection and initially includes cancellations.

## Access and operations

Koup Agents uses its local client and specialist grants. Agent 1 reporting requires the active specialist's report skill and the requesting person's reporting access to Meta Manager or Creative Head. It excludes hidden and inactive clients. This read-only report does not confer Platform editor permissions or expose the editor directory, identity fields or file links. GHL records require the original specialist's query skill and full active GHL coverage. The contact reference is pseudonymous. Its permitted attributes include source, tags, locality, creation time and first-touch ad references.

The local schema change is additive. The repeatable SQL installs nine foreign table definitions and restricted functions on the Agents database. The protected copy stays read-only. Use the existing local migration and source verification flow for a new installation. Restoring the earlier app code leaves those unused definitions in place.

Owners can open Agents, select a specialist or personal coordinator, and inspect recent work, seven-day run performance and the 14-day chart. Cancelled runs do not enter the success rate. Chat and the activity panel give plain-language updates. Private work remains redacted.
