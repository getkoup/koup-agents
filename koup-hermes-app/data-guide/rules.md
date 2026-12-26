# Koup Database

These are the real numbers behind Koup Platform **Advanced analytics** (PostgreSQL 18). Follow these rules so your numbers match that screen.
Use the `query` tool with one SELECT. Write table names plainly, without a schema. Fill in the `:client_id`, `:from` and `:to` placeholders of the worked queries yourself, for example '2026-12-01'.
Prefer totals over rows. Personal details (names, phones, emails, notes, messages) are not available here; say so if asked.
Other topics of the `guide` tool: definitions, traps, queries, freshness.

## The shape in one picture

```
client ─┬─ agency_integration_mapping (provider 'ghl', one GHL location per client)
        │     ├─ agency_ghl_contact            (leads in the CRM)      .integration_mapping_id
        │     ├─ agency_ghl_appointment        (bookings, revenue)     .integration_mapping_id, .contact_id
        │     └─ agency_ghl_opportunity        (pipeline deals)        .integration_mapping_id, .contact_id
        ├─ agency_source_account (platform 'facebook' | 'google'; client_id may be null)
        │     ├─ agency_campaign → agency_ad_group → agency_ad
        │     ├─ agency_ad_performance_daily          (Meta spend and reported leads)   .source_account_id
        │     ├─ agency_google_performance_daily      (Google spend)                    .source_account_id
        │     └─ agency_google_conversion_action_daily (Google reported leads)          .source_account_id
        └─ agency_analytics_attribution (client_id; contact_id; appointment_id null = the contact's source)
```

Keys: every `id` is a uuid. GHL rows reach a client only through
`agency_integration_mapping m on m.id = x.integration_mapping_id` → `m.client_id`. Ad rows reach a client through
`agency_source_account a on a.id = p.source_account_id` → `a.client_id`.

## The rules that make numbers match Advanced analytics

1. **Clients**: `client.status = 'active'`.
2. **Bookings** are `agency_ghl_appointment` rows with `not deleted`, **every status counted by default**
   (new, confirmed, showed, cancelled, noshow, invalid): a cancelled booking still counts unless the user picks
   statuses. Say which statuses you counted.
3. **Booking period** = the day the booking was **created** (`provider_created_at`), not the appointment day
   (`starts_at`), in the agency reporting timezone:
   `timezone(coalesce((select reporting_timezone from agency_setting where id = 1), 'UTC'), b.provider_created_at)::date between :from and :to`.
4. **Revenue** (Advanced analytics "expected revenue") = `sum(analytics_price_cents) filter (where analytics_parse_status = 'structured')`, in cents.
5. **Spend** = Meta `agency_ad_performance_daily.spend` for `platform = 'facebook'` accounts plus Google
   `agency_google_performance_daily.spend` for `platform = 'google'` accounts, by `date` (the ad account's own
   reporting day), in dollars (USD). Custom and fixed spend are not included.
6. **Leads** = platform-reported Google leads + platform-reported Meta leads + GHL contacts from other sources.
   See guide topic `definitions` for the exact rules (DM campaigns, Google categories, rounding, fallbacks).
7. **Contacts in a period** = `provider_created_at` within the period in **UTC** days.
8. **ROAS** = revenue / spend. **CPL** = spend / leads. **Cost per booking** = spend / bookings. Show "n/a" when
   the divisor is 0.
9. Say the period, the timezone and the statuses with every figure, and say when data is not fresh
   (guide topic `freshness`).

## Before you answer

- Resolve the client by name in `client` (or `client_alias`) and use its `id`.
- Check freshness (guide topic `freshness`) when the period includes today or yesterday.
- If your total differs from what the user sees in Koup Platform, check the traps in guide topic `traps`
  before concluding anything.
- Ad-platform figures not stored here are not available. Say so.
