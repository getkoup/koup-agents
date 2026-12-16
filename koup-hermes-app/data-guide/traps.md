# Traps

Checked against the live schema and aggregate counts (structure and counts only; no row data).

1. **Cancelled bookings count.** Advanced analytics counts every status by default, cancelled and no-show
   included. Filtering to `confirmed`/`showed` gives a smaller number than the screen. Ask, or say which you used.
2. **Booked day, not appointment day.** "Bookings last week" means bookings *created* last week
   (`provider_created_at`), not appointments that *happen* last week (`starts_at`). If the user means the
   appointment date, say you switched.
3. **Two timezones.** Bookings use `agency_setting.reporting_timezone` (UTC at the time of writing — check, it can
   change); contacts use UTC days; ad rows use each ad account's own day. A GHL location's
   `agency_integration_mapping.timezone` is *not* the reporting day, and neither is the reader's own clock: around
   midnight each gives a different count. The reader's clock only decides what "today" or "this week" means. Use
   another timezone only when the user asks for one, and name the one you used.
4. **Deleted bookings.** Always `not b.deleted`. Deleted rows exist in every status.
5. **Revenue only from parsed bookings.** `analytics_price_cents` counts only when
   `analytics_parse_status = 'structured'`. Some rows have a price but another parse status; those add no revenue.
   Parse statuses: structured, legacy_description, missing_description, invalid_structure, null.
6. **Contacts with no created time.** Contacts imported before November 2026 can have `provider_created_at` null.
   They are never in any period (Advanced analytics drops them too). Do not fall back to `created_at` (that is when
   Koup stored the row).
7. **Leads are platform-reported, not CRM rows.** For a client with Meta or Google accounts, leads come from the
   platform rows, not from counting `agency_ghl_contact` or `agency_lead`. `agency_lead` keeps only Windsor's
   90-day window of Meta form leads.
8. **DM campaigns.** A Meta campaign with "dm" as its own token in the name contributes messaging conversations
   and no forms; every other campaign contributes forms and no messages. Never add both for one campaign.
9. **Google categories.** `PAGE_VIEW` counts as a form only for an account that has no `REQUEST_QUOTE` or
   `SUBMIT_LEAD_FORM` action at all. `local_services_message_lead` is category `UNKNOWN` but counts as a message.
   Round each lead type separately before adding.
10. **Spend tables are split by platform.** `agency_ad_performance_daily` holds Meta (`facebook`) rows only and
    `agency_google_performance_daily` Google rows only. Filter `a.platform` anyway, as the screen does.
11. **Unassigned ad accounts.** `agency_source_account.client_id` is null for accounts not assigned to a client.
    Their spend belongs to no client; joins on `client_id` drop it.
12. **Connector selector.** `connector_account_id = connector || '__' || external_account_id` (for example
    `facebook__<id>`, `google_ads__<id>`). That is Windsor's `select_accounts` value. A Meta account appears
    under two connectors: `facebook` (performance) and `facebook_leads` (lead forms).
13. **Spend unit.** Performance `spend` is dollars (numeric). Booking prices and custom/fixed spend are cents
    (bigint). Convert before dividing.
14. **Inactive clients.** Advanced analytics lists `client.status = 'active'` only. A client total for an inactive
    client will not appear on the screen.
15. **Data ranges.** Stored rows start at different days per source (Meta performance from July 2026, Google from
    September 2026, appointments from January 2026 at the time of writing). For an earlier period, say the data starts later.
16. **Legacy timezone names.** Some locations use aliases such as `US/Eastern`; PostgreSQL accepts them.
17. **`agency_daily_report_metric` is a materialized view** for the daily report and can lag. Compute from the
    base tables for questions.
