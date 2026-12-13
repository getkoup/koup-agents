# Reporting evidence and limits

## What the follow-up exposed

A scoped, read-only review of a saved December 5–11, 2026 request found three successful campaign calls. A later value request tried an ad-only creative report with campaign grouping. The old tool silently ignored that grouping. A separate aggregate check for the same period found 121 non-deleted GHL bookings, 104 with an exact owned Meta campaign match. Of those, 98 had a price and six were unpriced. The other 17 fall outside this match, including other channels. These counts describe one snapshot. They cannot establish payment totals.

## Which report to use

- Use `describe_data` with the resolved client when available. It checks current tool and client access, reports connection coverage and shows the allowed report and query choices. A source switch, missing permission, incomplete sync and a covered period with no rows mean different things.
- For a campaign value follow-up, repeat `ad_breakdown` with the same client, level, inclusive dates and statuses. Repeat pagination inputs when revising a page. `update_of` identifies an earlier report and does not restore filters. A new request defaults to seven days ending at the data date. The maximum span is 92 days.
- Meta uses ad-account reporting days. Count the DM conversation, website lead or instant-form counter once per row. GHL uses the Agency timezone and booking creation time, all six statuses by default, including cancellations. Operational `booking_breakdown` instead uses UTC and excludes cancellations.
- [Campaign calculations](../packages/mcp/src/ad-breakdown.ts) aggregate performance separately from appointments. [Exact Meta matches](../packages/db/repeatable/30_views.sql) require the same client, appointment and contact and an owned entity at the selected level. Duplicate matches count once. Conflicts at a level stay unallocated. A campaign can match without a child ad. Platform can also infer DM credit from first-message evidence. Agents uses exact matches only.
- `bookingValue` sums structured USD appointment prices. Report `unpriced` alongside it. `unmatched` covers other selected GHL bookings and is separate from attributed totals. Missing attribution coverage yields unknown values. Totals span every page. Booking ROAS needs positive USD spend. Neither booking prices nor won opportunities prove collection.
- For receipts, use `square_payments` separately with client and dates. [Square SQL](../packages/db/repeatable/45_square.sql) scopes production locations by current client assignment, even when clients share a seller. Count completed payment totals including tax and tips. Subtract completed refunds once on their own creation days, including unlinked refunds. Days use each location’s timezone. Keep currencies separate and fees outside this calculation. No verified campaign or booking key exists. Sandbox events are excluded.

## Square prerequisites and checks

The protected copy had all four source tables and the mapped columns. The configured read-only role lacked SELECT access. Actual client assignments, sync coverage and collected amounts remain unverified. No source grants were changed. An authorized database owner would need to allow reads of only the mapped columns in `agency_square_connection`, `agency_square_location`, `agency_square_payment` and `agency_square_refund`. No credentials, buyer details, raw ledger tool or write access are needed.

The integration owner handles local rollout of migrations 0007 and 0010 and the repeatables. The independent Square switch is `app.optional_source_connection`. The API can check `app_private.square_accessible()`. Source verification warns on Square permission denial and fails on schema errors or required-source failures. Disabled or inaccessible sources have no amounts. Inactive locations, reconnects, unfinished backfill, dates outside the initial 13-month window and lagging watermarks make observed totals partial. Coverage describes sync evidence, not a settlement audit.

Platform references at locally cached commit `22600e6` include Agency Advanced Analytics `server/stored.ts`, `server/results.ts` and `server/metaLeads.ts`, Profit `server/ledger.ts` and `contracts.ts`, the database Square schema and `workers/agencySync/src/squareSync.ts`.

## Reproduce offline

Run `bun test packages/mcp/test/reports.test.ts`. The [synthetic fixture](../packages/mcp/test/report-fixture.ts) uses in-memory PostgreSQL tables in place of FDW transport, with the real scope, role, token and reporting SQL. It exercises authorized discovery, a filtered campaign revision, reconciliation to detail rows, a collections clarification, revoked access, partial coverage, DST boundaries, refunds and multiple currencies. The fixture does not verify remote FDW transport, provider output or the integrated chat UI.
