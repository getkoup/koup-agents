# Dashboards and connectors

## Creating a view

Go to **Dashboards → New dashboard**, or open your scheduled brief and choose **Create dashboard**. Pick the client, report and period. A dashboard opens with current data. A scheduled brief keeps a private dated copy. The two use the same reporting code.

Type `/dashboard` to open the form. To prefill it, add a client name or roster number, for example `/dashboard #1 --period 7 --focus bookings`. You can also ask “Create a bookings dashboard for [client name] for the last 7 days”. Check the client and period in the form before saving. You can choose 1, 7, 14 or 30 days. Refresh recomputes that many days through the current data cutoff and compares them with the preceding period.

The same client, focus and period reopens your existing layout and retains its audience. Check the audience label before sharing a link. **Only me** withdraws sharing, and **Remove** deletes that layout for everyone. Neither changes the underlying client data, conversations or saved briefs.

## Who sees what

| Action | Result |
| --- | --- |
| Create a dashboard | Private to the creator. Current client and Analyst report access are required. |
| Owner chooses selected teammates | Only selected colleagues with those permissions can use the link. |
| Owner chooses everyone with access | Eligible workspace users, including future members, can open the layout. |
| Copy the link | No change in permissions. There is no public or anonymous access. |
| Lose a specialist or client grant | Server reads recheck each viewer. An unavailable specialist section is hidden or marked unavailable. Loss of the client or Analyst hides the dashboard. |
| View as a teammate | Dashboard reads and writes are unavailable in preview mode. |

A dashboard never shares private chat messages or a person's saved brief. A reader can receive different numbers or sections from the creator if their current access differs. The prototype's identity picker is for local development. A deployment needs authenticated identity before it can serve a team.

## Reading the numbers

Daily bookings use GHL creation dates in UTC and exclude deleted or cancelled appointments. The expected value sums structured prices from the included appointments. Missing prices reduce coverage. A known zero price counts as priced. Expected value cannot confirm a payment.

A campaign comparison uses the Agency reporting timezone, its chosen booking statuses and exact ad attribution. For a fair comparison use the same dates and status set, check unassigned bookings, and distinguish spend per booking across the client from cost per attributed booking.

If Meta delivery is incomplete, the dashboard identifies partial results and withholds cost comparisons. An absent spend account or invalid currency leaves the ad section unavailable. Other permitted sections remain usable.

## Code path

1. [The chat command](../apps/web/src/components/chat/commands.ts) preselects the form. [The dashboard page](../apps/web/src/components/dashboards/Dashboards.tsx) renders data using the same [report components](../apps/web/src/components/briefs/ReportView.tsx) as briefs.
2. [The contract](../packages/contracts/src/index.ts) defines allowed views and periods. [Dashboard routes](../apps/runtime/src/dashboards.ts) validate the request and authorize the audience. [The layout table](../packages/db/migrations/0009_dashboards.sql) stores references and a revision counter. It contains no queries supplied by users, credentials or report data.
3. [Briefs](../apps/runtime/src/briefs.ts) perform scoped reads and redact results if access changes during a read. This keeps the query, calculation and disclosure rules in one place.

## Adding a connector

- For another read-only ad source, follow Meta in [Connections](../apps/runtime/src/connections.ts). Map each provider account to a canonical client in Platform, then expose the minimum fields through scoped views. Validate account coverage and current grants on the server. Reuse the existing Owner switch and read-only Admin display.
- For an optional source with a shared provider login, keep the seller login out of the ad account list. Map the business location to a single client. Check the source read privilege independently of the local switch. Return a precise gap for incomplete coverage or a missing permission.
- For a future push destination, keep delivery separate from reads. A delivery worker needs an approved recipient, current access, a stable event ID for deduplication and bounded retries. Send an authenticated link and recheck access on open. No push destination is enabled here.
- Test allowed, denied, disabled, partial and unavailable cases. Check that paging preserves totals, dates and currency. Use isolated fixtures for schema tests and the local rollback test for access. Never run the seed command to apply a layout change.
