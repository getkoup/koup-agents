-- Owner-approved named calculations. A null client is the agency scope. Each
-- (scope, name) has its own append-only versions; missing rows mean version 0
-- with no calculation. A SQL NULL rule removes it, or for a client resets to
-- agency inheritance. Only approved revisions live in calculation_revision.
-- Team suggestions and the Owner's decisions are separate append-only rows.
-- Rows hold only a canonical local label and one fixed calculation choice:
-- never operands, SQL, formulas, clocks, chats or source data.

-- Mirrors calculationName(): lowercase words, single spaces, bounded, and no
-- instruction, credential or query words.
create function app_private.calculation_name_valid(name text) returns boolean
language sql immutable set search_path = pg_catalog as $$
  select name is not null
    and char_length(name) between 2 and 40
    and name ~ '^[a-z]{1,16}( [a-z]{1,16}){0,5}$'
    and name !~ '\m(api|token|password|secret|key|credential|bearer|script|javascript|eval|execute|select|insert|update|delete|drop|grant|ignore|override|instructions?|system|prompt|qualified|verified|official)\M'
$$;

-- A non-empty selection of known options in canonical order without repeats.
create function app_private.calculation_selection_valid(v jsonb, options text[]) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
declare
  e jsonb;
  pos integer;
  last integer := 0;
begin
  if v is null or jsonb_typeof(v) <> 'array' or jsonb_array_length(v) = 0 then return false; end if;
  for e in select x from jsonb_array_elements(v) x loop
    if jsonb_typeof(e) <> 'string' then return false; end if;
    pos := array_position(options, e #>> '{}');
    if pos is null or pos <= last then return false; end if;
    last := pos;
  end loop;
  return true;
end $$;

-- Mirrors parseCalculationRule() on canonical input: exactly the keys of one
-- metric. The runtime still reparses every stored rule and fails closed.
create function app_private.calculation_rule_valid(rule jsonb) returns boolean
language sql immutable set search_path = pg_catalog as $$
  select coalesce(jsonb_typeof(rule) = 'object' and jsonb_typeof(rule->'metric') = 'string' and (
    (rule->>'metric' = 'spend' and rule - 'metric' = '{}'::jsonb)
    or (rule->>'metric' in ('leads','cost_per_lead')
      and rule - array['metric','sources'] = '{}'::jsonb
      and app_private.calculation_selection_valid(rule->'sources', array['dm','website','form']))
    or (rule->>'metric' in ('attributed_bookings','cost_per_booking','booking_value','booking_roas')
      and rule - array['metric','statuses'] = '{}'::jsonb
      and app_private.calculation_selection_valid(rule->'statuses',
        array['confirmed','showed','new','cancelled','noshow','invalid']))
    or (rule->>'metric' = 'collections'
      and rule - array['metric','currency'] = '{}'::jsonb
      and jsonb_typeof(rule->'currency') = 'string'
      and rule->>'currency' ~ '^[A-Z]{3}$')), false)
$$;

create table app.calculation_revision (
  client_id uuid references app.client_roster(client_id) on delete cascade,
  name text not null check (app_private.calculation_name_valid(name)),
  version integer not null check (version >= 1),
  rule jsonb check (rule is null or app_private.calculation_rule_valid(rule)),
  author_id uuid not null references app.app_user(id),
  created_at timestamptz not null default clock_timestamp(),
  restored_version integer check (restored_version is null or (restored_version >= 0 and restored_version < version)),
  unique nulls not distinct (client_id, name, version)
);

-- Suggestions from active team members. Never effective until the Owner
-- publishes the same rule through a signed preview.
create table app.calculation_proposal (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references app.client_roster(client_id) on delete cascade,
  name text not null check (app_private.calculation_name_valid(name)),
  rule jsonb not null check (app_private.calculation_rule_valid(rule)),
  author_id uuid not null references app.app_user(id),
  created_at timestamptz not null default clock_timestamp()
);
create index calculation_proposal_scope on app.calculation_proposal (client_id, created_at);

-- One final decision per proposal. An acceptance names the approved revision.
create table app.calculation_decision (
  proposal_id uuid primary key references app.calculation_proposal(id) on delete cascade,
  decision text not null check (decision in ('accepted','declined')),
  version integer check ((decision = 'accepted') = (version is not null)),
  decided_by uuid not null references app.app_user(id),
  decided_at timestamptz not null default clock_timestamp()
);

create function app_private.calculation_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'calculation history is append-only';
end $$;
create trigger calculation_revision_append_only before update on app.calculation_revision
  for each row execute function app_private.calculation_append_only();
create trigger calculation_proposal_append_only before update on app.calculation_proposal
  for each row execute function app_private.calculation_append_only();
create trigger calculation_decision_append_only before update on app.calculation_decision
  for each row execute function app_private.calculation_append_only();

-- Every calculation write takes one transaction lock, so versions, the scope
-- limit and pending bounds hold even for direct inserts. Versions are
-- contiguous, each revision changes the head, a restore copies an existing
-- version, and a scope holds at most 20 active calculations. Messages carry
-- no names or rules.
create function app_private.calculation_revision_check() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  head_version integer;
  head_rule jsonb;
  active integer;
begin
  perform pg_advisory_xact_lock(hashtext('app.calculation_revision'));
  select version, rule into head_version, head_rule from app.calculation_revision
    where client_id is not distinct from new.client_id and name = new.name order by version desc limit 1;
  if new.version <> coalesce(head_version, 0) + 1 then
    raise exception using errcode = '23514', message = 'calculation versions must be contiguous';
  end if;
  if new.rule is not distinct from head_rule then
    raise exception using errcode = '23514', message = 'calculation revision must change the calculation';
  end if;
  if new.restored_version is not null and new.restored_version > 0 and not exists (
      select 1 from app.calculation_revision where client_id is not distinct from new.client_id
        and name = new.name and version = new.restored_version and rule is not distinct from new.rule) then
    raise exception using errcode = '23514', message = 'calculation restore must copy an existing version';
  end if;
  if new.restored_version = 0 and new.rule is not null then
    raise exception using errcode = '23514', message = 'calculation restore of version 0 removes it';
  end if;
  if new.rule is not null and head_rule is null then
    select count(*) into active from (
      select distinct on (name) rule from app.calculation_revision
        where client_id is not distinct from new.client_id order by name, version desc) h
      where h.rule is not null;
    if active >= 20 then
      raise exception using errcode = '23514', message = 'calculation scope is full';
    end if;
  end if;
  return new;
end $$;
create trigger calculation_revision_check before insert on app.calculation_revision
  for each row execute function app_private.calculation_revision_check();

-- At most 20 undecided suggestions per scope.
create function app_private.calculation_proposal_check() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtext('app.calculation_revision'));
  if (select count(*) from app.calculation_proposal p
      where p.client_id is not distinct from new.client_id
        and not exists (select 1 from app.calculation_decision d where d.proposal_id = p.id)) >= 20 then
    raise exception using errcode = '23514', message = 'calculation suggestions are full';
  end if;
  return new;
end $$;
create trigger calculation_proposal_check before insert on app.calculation_proposal
  for each row execute function app_private.calculation_proposal_check();

-- An acceptance must name the approved revision of the same scope, name and rule.
create function app_private.calculation_decision_check() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtext('app.calculation_revision'));
  if new.decision = 'accepted' and not exists (
      select 1 from app.calculation_proposal p join app.calculation_revision r
        on r.client_id is not distinct from p.client_id and r.name = p.name and r.rule = p.rule
      where p.id = new.proposal_id and r.version = new.version) then
    raise exception using errcode = '23514', message = 'calculation acceptance must name its revision';
  end if;
  return new;
end $$;
create trigger calculation_decision_check before insert on app.calculation_decision
  for each row execute function app_private.calculation_decision_check();
