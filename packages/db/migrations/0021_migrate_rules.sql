-- W5: copy the three legacy rule stores into app.business_rule_revision and
-- move undecided calculation proposals into app.learning_proposal. Legacy
-- tables are left untouched (read-only history); nothing reads them after
-- this migration.
--
-- Only effective heads are copied, so the new effective_rules() resolution
-- gives the same answer as the legacy resolvers for every client:
--   reporting  a non-null client head replaces all three agency choices, so
--              each of its three keys is written (active if on, retired if
--              off). A null client head inherits, so it is not copied.
--   workflows  heads with instructions are copied; null heads (removed, or a
--              client reset to inherit) are not.
--   calcs      heads with a rule are copied, version preserved so pinned
--              references keep resolving; null heads are not.

-- A named calculation's rule_key is derived from its name, so the same name
-- has the same key in every scope. Names are lower-case words joined by
-- single spaces (calculation_name_valid), so the mapping is one to one.
-- Names longer than the key limit end in an md5 suffix.
create function app_private.calculation_rule_key(p_name text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case when char_length(k) <= 81 then k
    else left(k, 72) || '-' || left(md5(p_name), 8) end
  from (select 'calc.' || replace(p_name, ' ', '_') as k) s
$$;

-- A workflow's rule_key is derived from its phrase: lower-case ASCII words
-- joined by underscores, at most 60 characters; anything else gets an md5
-- suffix so distinct phrases never share a key.
create function app_private.workflow_rule_key(p_phrase text) returns text
language sql immutable set search_path = pg_catalog as $$
  select 'workflow.' || case
    when s ~ '^[a-z0-9][a-z0-9_]{0,59}$' and s = replace(lower(p_phrase), ' ', '_') then s
    when s = '' then left(md5(p_phrase), 12)
    else left(s, 47) || '-' || left(md5(p_phrase), 12) end
  from (select btrim(regexp_replace(lower(p_phrase), '[^a-z0-9]+', '_', 'g'), '_') as s) x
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

-- Workflows.
with heads as (
  select distinct on (client_id, phrase) client_id, phrase, version, instructions, author_id, created_at
  from app.chat_workflow_revision order by client_id, phrase, version desc
)
insert into app.business_rule_revision (rule_key, client_id, version, kind, title, applies_when,
  instruction, migrated_from, author_id, created_at)
select app_private.workflow_rule_key(h.phrase), h.client_id, h.version, 'workflow',
  case when char_length(btrim(h.phrase)) >= 3 then h.phrase else '“' || h.phrase || '”' end,
  'When the user asks: "' || h.phrase || '" or something with the same meaning',
  h.instructions,
  jsonb_build_object('table','chat_workflow_revision','client_id',h.client_id,'phrase',h.phrase,'version',h.version),
  h.author_id, h.created_at
from heads h where h.instructions is not null;

-- Named calculations. Versions are kept so a pinned name, source and version
-- still resolves.
with heads as (
  select distinct on (client_id, name) client_id, name, version, rule, author_id, created_at
  from app.calculation_revision order by client_id, name, version desc, created_at desc
)
insert into app.business_rule_revision (rule_key, client_id, version, kind, title, applies_when,
  params, migrated_from, author_id, created_at)
select app_private.calculation_rule_key(h.name), h.client_id, h.version, 'calculation', h.name,
  'Only when the user names "' || h.name || '"', h.rule,
  jsonb_build_object('table','calculation_revision','client_id',h.client_id,'name',h.name,'version',h.version),
  h.author_id, h.created_at
from heads h where h.rule is not null;

-- Undecided calculation suggestions become pending rule proposals for the
-- Owner, credited to the Analyst (the only agent that proposes rules) on
-- behalf of the person who suggested them.
insert into app.learning_proposal (target, action, target_key, client_id, base_version, payload,
  reason, proposed_by_agent_id, proposed_for_user_id, created_at)
select 'rule', case when h.version is null then 'create' else 'update' end,
  app_private.calculation_rule_key(p.name), p.client_id, h.version,
  jsonb_build_object('kind','calculation','title',p.name,
    'applies_when','Only when the user names "' || p.name || '"','params',p.rule,
    'migrated_from',jsonb_build_object('table','calculation_proposal','id',p.id)),
  'Named calculation suggested before the intelligence migration; still awaiting a decision.',
  'account_analyst', p.author_id, p.created_at
from app.calculation_proposal p
left join lateral (select max(b.version) as version from app.business_rule_revision b
  where b.rule_key = app_private.calculation_rule_key(p.name) and b.client_id is not distinct from p.client_id) h on true
where not exists (select from app.calculation_decision d where d.proposal_id = p.id);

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

-- Fidelity check: every copied head is present exactly once.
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

  select count(*) into expected from (
    select distinct on (client_id, phrase) instructions from app.chat_workflow_revision
    order by client_id, phrase, version desc) h where h.instructions is not null;
  select count(*) into actual from app.business_rule_revision where migrated_from->>'table' = 'chat_workflow_revision';
  if expected <> actual then raise exception 'workflow migration: expected % rows, wrote %', expected, actual; end if;

  select count(*) into expected from (
    select distinct on (client_id, name) rule from app.calculation_revision
    order by client_id, name, version desc, created_at desc) h where h.rule is not null;
  select count(*) into actual from app.business_rule_revision where migrated_from->>'table' = 'calculation_revision';
  if expected <> actual then raise exception 'calculation migration: expected % rows, wrote %', expected, actual; end if;

  select count(*) into expected from app.calculation_proposal p
    where not exists (select from app.calculation_decision d where d.proposal_id = p.id);
  select count(*) into actual from app.learning_proposal where payload->'migrated_from'->>'table' = 'calculation_proposal';
  if expected <> actual then raise exception 'calculation proposal migration: expected % rows, wrote %', expected, actual; end if;
end $$;

drop table w5_reporting_text;
