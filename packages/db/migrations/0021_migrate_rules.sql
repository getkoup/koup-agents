-- W5: copy the legacy reporting choices into app.business_rule_revision and
-- seed the agency defaults. Legacy tables are left untouched (read-only
-- history); nothing reads them after this migration.
--
-- This release is a clean start for workflows and named calculations: the
-- product had no production data to protect, so legacy chat workflows,
-- calculation revisions and undecided calculation suggestions are NOT copied
-- (docs/intelligence/contract-changes.md, "Clean start"). The new stores start
-- from the seeded defaults only, which also means no legacy name, phrase or
-- version can break this migration. A calculation reference pinned before the
-- upgrade never resolves to a rule created afterwards, because
-- calculation_reference_allowed only accepts a revision created before the
-- reference was made (46_calculations.sql).
--
-- Reporting choices are still copied: they are three fixed keys with fixed
-- text, so legacy data cannot collide or fail a constraint. A non-null client
-- head replaces all three agency choices, so each of its three keys is written
-- (active if on, retired if off). A null client head inherits, so it is not
-- copied.

-- A named calculation's rule_key is derived from its name, so the same name
-- has the same key in every scope (the runtime and the constraint below use
-- it). Names are lower-case words joined by single spaces (calculation_name_valid), so the mapping is one to one.
-- Names longer than the key limit end in an md5 suffix.
create function app_private.calculation_rule_key(p_name text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case when char_length(k) <= 81 then k
    else left(k, 72) || '-' || left(md5(p_name), 8) end
  from (select 'calc.' || replace(p_name, ' ', '_') as k) s
$$;

-- Calculation rows carry their name in title, and their key follows from it.
-- Other kinds may not use the calc. prefix.
alter table app.business_rule_revision
  add constraint business_rule_revision_calculation_name check (
    kind <> 'calculation' or (app_private.calculation_name_valid(title)
      and rule_key = app_private.calculation_rule_key(title))),
  add constraint business_rule_revision_calc_prefix check (
    kind = 'calculation' or rule_key not like 'calc.%');

-- Fixed instruction text per legacy reporting choice, as prompt.ts phrased it
-- for the Analyst (apps/runtime/src/prompt.ts lines 146-153 at f6c7e12).
create temporary table w5_reporting_text (key text primary key, title text, applies_when text, instruction text);
insert into w5_reporting_text values
  ('reporting.order.booking_value_first', 'Show expected booking value first',
   'an answer reports booking value',
   'When reporting booking value, show expected booking value first.'),
  ('reporting.order.collections_first', 'Show collections first',
   'an answer shows both collections and expected booking value',
   'When an answer shows both collections and expected booking value, show collections first.'),
  ('reporting.include_collections', 'Include collections with booking value',
   'an answer reports booking value for a client and period',
   'When reporting booking value for a client and period, unless the user asks otherwise, also use permitted square_payments collections for the same client and period. Report them separately per currency. Never net, convert, match or attribute collections to bookings, campaigns or ads. If unavailable or denied, say so and keep the supported booking figures.'),
  ('reporting.separate_dm', 'Show DM-labelled bookings separately',
   'an answer reports bookings or booking value',
   'When reporting bookings or booking value, show the DM-labelled bookings as a labelled subset of the total, only where the report returns that split. Never add it to the total or credit a campaign or ad from a DM label.');

-- Reporting. The legacy order choice is one of three values; it becomes the
-- key reporting.order with the chosen ordering's instruction, so a client
-- that picked as_asked over an agency ordering retires that key.
with heads as (
  select distinct on (client_id) client_id, version, rule, author_id, created_at
  from app.reporting_rule_revision order by client_id, version desc
), choices as (
  select h.*, c.key, c.on_, c.text_key
  from heads h
  cross join lateral (values
    ('reporting.order', h.rule->>'order' <> 'as_asked',
      'reporting.order.' || case when h.rule->>'order' = 'as_asked' then 'booking_value_first' else h.rule->>'order' end),
    ('reporting.include_collections', (h.rule->>'includeCollections')::boolean, 'reporting.include_collections'),
    ('reporting.separate_dm', (h.rule->>'separateDm')::boolean, 'reporting.separate_dm')
  ) as c(key, on_, text_key)
  where h.rule is not null and (h.client_id is not null or c.on_)
)
insert into app.business_rule_revision (rule_key, client_id, version, kind, title, applies_when,
  instruction, params, status, migrated_from, author_id, created_at)
select c.key, c.client_id, c.version, 'answer',
  case when c.key = 'reporting.order' then 'Reporting order' else t.title end,
  t.applies_when, t.instruction, c.rule,
  case when c.on_ then 'active' else 'retired' end,
  jsonb_build_object('table','reporting_rule_revision','client_id',c.client_id,'version',c.version,'choice',c.key),
  c.author_id, c.created_at
from choices c join w5_reporting_text t on t.key = c.text_key;

-- Agency defaults (plan 7.6), added only when no agency row has the key.
-- The daily thresholds copy hermes/souls/account_analyst.md lines 16, 18, 19
-- and 22 at f6c7e12 verbatim. reporting.separate_dm is not seeded: today's
-- default (no rule) is off, so it stays absent unless migrated above.
insert into app.business_rule_revision (rule_key, version, kind, title, applies_when, instruction, migrated_from)
select v.rule_key, 1, 'answer', v.title, v.applies_when, v.instruction, v.source
from (values
  ('answer.breakdown_columns', 'Ad performance breakdown columns',
   'a breakdown of ad performance by campaign, ad set or ad',
   'Columns: name, spend, leads, CPL, bookings, cost per booking; add booking value when available. Sort by spend, highest first.',
   '{"seed":"plan 7.6"}'::jsonb),
  ('daily.marketing_thresholds', 'Daily review: marketing thresholds',
   'the daily review or a question about whether marketing is on track',
   '- MARKETING: cost per lead or lead volume is the problem, OR one ad or ad set is clearly wasting money even when the totals look fine: spend of at least 3x the client CPL with CPL above 2x the client CPL (or no leads), or spend of at least 2x the client CAC with zero bookings. Name those ad ids in the handoff.
If bookings beat the goal by more than 3x, say the goal looks unset (a default), and judge on CPL, CAC and the trend instead.',
   '{"seed":"hermes/souls/account_analyst.md:18,22"}'::jsonb),
  ('daily.sales_thresholds', 'Daily review: sales thresholds',
   'the daily review or a question about whether sales follow-up is on track',
   '2. If bookings are below the daily goal, also run `report speed_to_lead` and `report appointment_outcomes`.
- SALES: leads are fine but bookings are poor.',
   '{"seed":"hermes/souls/account_analyst.md:16,19"}'::jsonb)
) as v(rule_key, title, applies_when, instruction, source)
where not exists (select from app.business_rule_revision b where b.rule_key = v.rule_key and b.client_id is null);

-- Fidelity check: every copied reporting head is present exactly once.
do $$
declare expected integer; actual integer;
begin
  select count(*) into expected from (
    select distinct on (client_id) client_id, rule from app.reporting_rule_revision order by client_id, version desc) h
    cross join lateral (values (h.rule->>'order' <> 'as_asked'), ((h.rule->>'includeCollections')::boolean),
      ((h.rule->>'separateDm')::boolean)) v(on_)
    where h.rule is not null and (h.client_id is not null or v.on_);
  select count(*) into actual from app.business_rule_revision where migrated_from->>'table' = 'reporting_rule_revision';
  if expected <> actual then raise exception 'reporting rule migration: expected % rows, wrote %', expected, actual; end if;
end $$;

drop table w5_reporting_text;
