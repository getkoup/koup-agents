# Metric definitions

These are the Koup Platform Advanced analytics definitions (apps/platformWeb advancedAnalytics: `server/load.ts`,
`server/stored.ts`, `server/metaLeads.ts`, `calculations.ts`). Use them unless the user asks for something else,
and say so when you do.

## Period and timezone

| Figure | Day it belongs to | Timezone |
| --- | --- | --- |
| Bookings, revenue | `agency_ghl_appointment.provider_created_at` (created, not appointment time) | `agency_setting.reporting_timezone` (id = 1), default UTC |
| GHL contacts | `agency_ghl_contact.provider_created_at` | UTC days |
| Meta spend and leads | `agency_ad_performance_daily.date` | the Meta ad account's own reporting day |
| Google spend and leads | `agency_google_performance_daily.date`, `agency_google_conversion_action_daily.date` | the Google ad account's own reporting day |

A period `from`..`to` is inclusive on both ends. A booking day is
`timezone(coalesce((select reporting_timezone from agency_setting where id = 1), 'UTC'), provider_created_at)::date`.
Contacts use `provider_created_at >= (:from::date::timestamp at time zone 'UTC')` and
`provider_created_at < ((:to::date + 1)::timestamp at time zone 'UTC')`.

## Bookings

- Rows of `agency_ghl_appointment` with `not deleted`.
- Statuses: all six by default (`new`, `confirmed`, `showed`, `cancelled`, `noshow`, `invalid`). The user can pick
  a subset; every count, revenue and ROAS then uses the subset.
- Client: `join agency_integration_mapping m on m.id = b.integration_mapping_id` → `m.client_id`.

## Revenue (expected revenue)

- `sum(analytics_price_cents) filter (where analytics_parse_status = 'structured')` over the bookings above.
- Cents (divide by 100 for dollars). A booking whose description was not parsed (`legacy_description`,
  `missing_description`, `invalid_structure`, null) adds a booking but no revenue.

## Spend

- Meta: `sum(p.spend)` from `agency_ad_performance_daily p join agency_source_account a on a.id = p.source_account_id`
  where `a.platform = 'facebook'` and `p.date between :from and :to`.
- Google: `sum(p.spend)` from `agency_google_performance_daily p join agency_source_account a on a.id = p.source_account_id`
  where `a.platform = 'google'` and `p.date` in the period.
- Dollars, USD. Advanced analytics multiplies by 100 and rounds to whole cents per side before adding.
- `agency_custom_spend` and `agency_fixed_spend` are not part of it.

## Leads

Total leads = Google leads + Meta leads + other contacts.

**Google leads** (client has at least one `platform = 'google'` source account): from
`agency_google_conversion_action_daily` in the period, per client:

- calls = `sum(conversions) filter (where category = 'PHONE_CALL_LEAD')`
- forms = `sum(conversions) filter (where category in ('REQUEST_QUOTE','SUBMIT_LEAD_FORM') or (not has_forms and category = 'PAGE_VIEW'))`,
  where `has_forms` = the account has any `REQUEST_QUOTE` or `SUBMIT_LEAD_FORM` row at all (any date)
- messages = `sum(conversions) filter (where action_name = 'local_services_message_lead')` (its category is
  `UNKNOWN`)
- Google leads = `round(calls) + round(forms) + round(messages)`. Each type is rounded on its own, then added.

**Meta leads** (client has at least one `platform = 'facebook'` source account): from
`agency_ad_performance_daily p left join agency_campaign c on c.id = p.campaign_id` in the period:

- A **DM campaign** is one whose name holds "dm" as its own token: `coalesce(c.name,'') ~* '(^|[^a-z])dm([^a-z]|$)'`
  (e.g. `DM_$299_1104`, `$499 Ceramic Dm 29th dec`).
- forms = `sum(case when DM then 0 else coalesce(p.meta_lead_forms,0) end)`
- messages = `sum(case when DM then coalesce(p.messaging_conversations,0) else 0 end)`
- Meta leads = forms + messages.

**Fallback**: a client with no Google account counts its GHL contacts attributed to `google` instead; the same for
Meta with contacts attributed to `meta`.

**Other contacts**: GHL contacts created in the period whose contact attribution
(`agency_analytics_attribution` with `appointment_id is null`, same client) has a source that is null or not
`google`/`meta` (website, unmatched, returning_customer, or no attribution row).

## Ratios

- ROAS = revenue / spend (both in the same unit). None when spend is 0.
- CPL = spend / leads, rounded to whole cents. None when leads is 0.
- Cost per booking = spend / bookings.
- Booking rate = bookings / leads.

## Attribution

`agency_analytics_attribution` has two kinds of rows:

- **Contact rows** (`appointment_id is null`): one per (client_id, contact_id). `source` is google, meta, website
  or unmatched.
- **Booking rows** (`appointment_id` set): one per appointment. `source` can also be `returning_customer`.
- `match_level`: exact, tag, staff_note, none. Campaign and ad drill-downs count only `match_level = 'exact'` with a
  `campaign_id` (or `ad_id`).
- `first_*` columns hold the first touch; the unprefixed ones the touch used.
