# Source notes (workstream A)

The app reads the **real protected copy** (`koup_platform_production_copy` on 127.0.0.1:55441) as the read-only role `koup_preflight`. Read-only means SELECT through postgres_fdw only. The fixture settings are kept in `.env.bak-fixture`.

`bun run db:verify-source` passes against the real copy: all 20 foreign tables (18 in `src`; in `src_pii`, `agency_ghl_contact_masking` and `agency_lead_masking`) and all 14 `koup_data` views. Every † column exists on the real copy.

The fdw user mapping exists only for `koup_agents_owner`. To read `src_pii` as superuser, run `set local role koup_agents_owner` first.

## Real-copy findings

- **Currency:** USD. Budgets are whole units (`15` = 15.00 USD/day), not cents.
- **Platform value:** `facebook`, not `meta`.
- **Status:** ad and campaign `status` is never synced (always null). Ad-set status is null for about half of the rows. Use spend and `last_spend_date` (in `ad_breakdown`) to decide what is live.
- **Ad-set budgets:** often null. In that case the budget sits on the campaign.
- **Leads:** Use `ad_daily.reported_leads`. The Advanced Analytics campaign rule uses messaging conversations for standalone DM and Meta form leads otherwise.
- **Bookings:** The operational summary counts non-cancelled appointments by creation date (UTC). The Creative performance report uses agency-local creation date and exact owned Meta ad matches for the selected GHL statuses, including cancellations by default. Structured prices supply expected booking value in USD. Missing prices are counted separately and do not imply payment. `appointment_outcomes` counts by `starts_at`.
- **Daily goal:** on many clients this is a default, not a real target. Bookings can beat it by 3x or more.
- **City and out of area:**
  - The contact `raw_payload` has no `city`, `state` or `country` keys.
  - City and area come from the lead-form answers in `src_pii.agency_lead_masking`, exposed as `leads.area_answer` and `leads.city`.
  - `service_area_cities` is seeded from the lead-form area key.
  - Out of area is null with a `data_gap` when no area answer exists.
- **Targeting:** live Meta targeting is not in the source. Targeting proposals have no base to compare against.
- **Speed to lead:** human response time comes from the messages table. Reports quote the human figure separately from automated replies.

## Masking

- Free text is masked by `app_private.mask_text`, which removes phone numbers, emails and contact names.
- Names and phones from other sources in free text can still slip through.
- `post_to_client_group` refuses a post that contains a contact's full multi-word name as a phrase. Single words are allowed, because blocking them stopped almost every post on real data.
