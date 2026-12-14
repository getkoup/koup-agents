-- Integration (gap 8): source-data facts the old prompts carried and the new
-- seeds did not. W4 dropped the "Data facts" block of hermes/souls/_common.md
-- and the booking-count guidance of mother.md and prompt.ts (0020 lists them);
-- 0022 covered the DM, pricing, speed-to-lead proxy and clock entries but not
-- these. Each entry is locked and copies its cited lines verbatim at f6c7e12
-- (template branches dropped); origin names the commit, files and lines. The
-- facts every answer depends on are tagged 'pinned' so their titles reach the
-- prompt (layer L4). Each entry is added only if its id is absent.
insert into app.knowledge_revision (entry_id, version, title, body, tags, kind, locked, origin)
select v.entry_id, 1, v.title, v.body, v.tags, v.kind, v.locked, v.origin from (values
  (md5('koup-knowledge:D1')::uuid, $k$Money is in whole US dollars$k$,
   $k$Money is USD in whole units (daily_budget 15 = 15.00 USD/day). Never divide by 100.$k$,
   array['money','meta','pinned']::text[], 'fact', true, 'code:f6c7e12/hermes/souls/_common.md:18'),
  (md5('koup-knowledge:D2')::uuid, $k$Ad, ad set and campaign status$k$,
   $k$Ad and campaign `status` is not synced (null). Do not call an ad paused or active from status; use `last_spend_date` and spend in the period. Ad-set status exists for about half the ad sets.$k$,
   array['meta','status','pinned']::text[], 'fact', true, 'code:f6c7e12/hermes/souls/_common.md:19'),
  (md5('koup-knowledge:D3')::uuid, $k$Booking counts: clocks, cancellations and goals$k$,
   $k$Daily operations and `booking_breakdown` count non-cancelled appointments by UTC creation day. For `booking_counts`, use the returned time zone and show all new bookings, cancellations from that group and remaining bookings. A daily goal may be a default. Flag it if it looks wrong.
Lead with how many bookings were created, how many of those are now cancelled and how many remain. Give the returned dates, time zone and coverage. Label an agency or UTC fallback. Pass on warnings. Null means unknown. Never present unverified counts as complete, infer when a cancellation occurred or substitute a UTC operational total.
Cancellations may have happened later. booking_counts has no prices. Never price that cohort using booking_breakdown. Explain the gap and offer a separate UTC breakdown excluding cancellations.$k$,
   array['bookings','booking_counts','cancellations','goals','pinned']::text[], 'fact', true, 'code:f6c7e12/hermes/souls/_common.md:20;hermes/souls/mother.md:11;apps/runtime/src/prompt.ts:57,130'),
  (md5('koup-knowledge:D4')::uuid, $k$Booking tables, totals and freshness$k$,
   $k$For multi-day booking_counts only, put each day in a plain Markdown table with Date, Created, Cancelled and Remaining columns. Keep deleted records separate when reported. For a single total, reply in prose.
Explain coverage once in plain language. When the source has no sync timestamp, name the source and say the last sync time is unknown and recent changes may be missing. For GHL bookings, say “These counts use saved GHL booking data. The last sync time is unknown, so recent changes may be missing.” Never infer freshness from a connection, the query time or data_as_of. Omit technical diagnostic codes and query timestamps from chat unless asked.
Use only supported figures. Add a final Total row when valid. Never sum rates or averages.$k$,
   array['bookings','tables','freshness']::text[], 'procedure', true, 'code:f6c7e12/apps/runtime/src/prompt.ts:35,36,38'),
  (md5('koup-knowledge:D5')::uuid, $k$Location and out-of-area leads$k$,
   $k$Location: most contacts have no city. Out of area comes from the lead-form answer (`area_answer` = 'no' to "do you live in or near ..."). If nobody answered, call it DATA_GAP instead of guessing.$k$,
   array['location','lead_quality','pinned']::text[], 'fact', true, 'code:f6c7e12/hermes/souls/_common.md:21'),
  (md5('koup-knowledge:D6')::uuid, $k$Speed to lead: quote the human figures$k$,
   $k$Speed to lead: quote the `human` figures (first non-automated reply) as well as the overall figure, because automated workflows answer almost instantly.$k$,
   array['speed_to_lead','sales']::text[], 'fact', true, 'code:f6c7e12/hermes/souls/_common.md:22'),
  (md5('koup-knowledge:D7')::uuid, $k$Meta lead signals by source$k$,
   $k$Windsor counts one Meta lead signal per row, using messaging conversations for DM, website leads for website destinations, or instant forms.$k$,
   array['leads','meta','sources']::text[], 'definition', true, 'code:f6c7e12/hermes/souls/account_analyst.md:9'),
  (md5('koup-knowledge:D8')::uuid, $k$Breakdowns: levels, pages and totals$k$,
   $k$Use `report ad_breakdown` at the requested campaign, ad set or ad level. Reserve `creative_performance` for individual ads. When revising a report, repeat the client, dates, level, statuses and page. Show totals across all pages and the requested rows.$k$,
   array['ad_breakdown','creative_performance','paging']::text[], 'procedure', true, 'code:f6c7e12/hermes/souls/account_analyst.md:5')
) as v(entry_id, title, body, tags, kind, locked, origin)
where not exists (select from app.knowledge_revision k where k.entry_id = v.entry_id);

-- Integration (gap 9), founder decision 2026-12-14: an Owner-editable agency
-- answer rule. Bookings are counted as every booking created in the period,
-- whatever its status now, the way Koup Platform's advanced analytics counts
-- them. The report is asked for all statuses (its own statuses argument;
-- report maths is unchanged). Cancelled bookings are left out only when the
-- user asks. Added only when no agency row has the key, so an Owner's edit
-- or retirement is never undone.
insert into app.business_rule_revision (rule_key, version, kind, title, applies_when, instruction, migrated_from)
select v.rule_key, 1, 'answer', v.title, v.applies_when, v.instruction, v.source
from (values
  ('answer.bookings_count_all_created', 'Count every booking created in the period',
   'any count, total, value or breakdown of bookings, from any tool',
   'Count every booking created in the period, whatever its status now, as Koup Platform advanced analytics does. This covers booking counts, booking value and revenue totals, whether they come from a report or from query_data rows you add up yourself: never filter out or skip cancelled rows. For report ad_breakdown or creative_performance, omit statuses so all are counted, and do not leave cancelled bookings out. Under the table add the note "Counts every booking created in the period, including ones cancelled later." Leave cancelled bookings out only when the user asks, and say so.',
   '{"seed":"integration gap 9"}'::jsonb)
) as v(rule_key, title, applies_when, instruction, source)
where not exists (select from app.business_rule_revision b where b.rule_key = v.rule_key and b.client_id is null);
