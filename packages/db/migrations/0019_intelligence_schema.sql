-- Mira intelligence, shared schema (build plan section 3.1, workstream W1).
-- Additive only: new tables, head views, one resolution function and one new
-- column on app.message. No legacy table is altered except by adding a column.
-- Owners of the data: prompts W4, knowledge and rules W5, learning W6,
-- evidence and message visibility W2/W3. Nothing reads these tables yet.

-- Prompts. target = '_shared' or an app.agent.id (custom specialists included).
create table app.prompt_revision (
  target text not null check (target = '_shared' or target ~ '^[a-z][a-z0-9_]{1,40}$'),
  version integer not null check (version >= 1),
  body text not null check (length(body) between 1 and 12000),
  restored_version integer check (restored_version is null or restored_version < version),
  source_proposal_id uuid,
  note text check (length(note) <= 500),
  author_id uuid references app.app_user(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key (target, version)
);
create view app.prompt_head as
  select distinct on (target) * from app.prompt_revision order by target, version desc;

-- array_to_string is only STABLE, and a generated column needs an IMMUTABLE
-- expression. Tags are plain text[], so joining them is immutable in practice.
create function app_private.knowledge_tags_text(tags text[]) returns text
language sql immutable set search_path = pg_catalog as $$
  select coalesce(array_to_string(tags, ' '), '')
$$;

-- Knowledge. entry_id is stable; each edit adds a version; status 'retired' hides it.
create table app.knowledge_revision (
  entry_id uuid not null,
  version integer not null check (version >= 1),
  client_id uuid references app.client_roster(client_id) on delete cascade,
  title text not null check (length(btrim(title)) between 3 and 120),
  body text not null check (length(body) between 1 and 2000),
  tags text[] not null default '{}' check (cardinality(tags) <= 8),
  kind text not null check (kind in ('definition','fact','procedure','glossary')),
  status text not null default 'active' check (status in ('active','retired')),
  locked boolean not null default false,
  origin text not null check (origin ~ '^(seed|code:[^ ]+|owner|learning:[0-9a-f-]{36})$'),
  restored_version integer,
  author_id uuid references app.app_user(id),
  created_at timestamptz not null default clock_timestamp(),
  search tsvector generated always as (
    setweight(to_tsvector('english'::regconfig, title), 'A') ||
    setweight(to_tsvector('english'::regconfig, app_private.knowledge_tags_text(tags)), 'B') ||
    setweight(to_tsvector('english'::regconfig, body), 'C')) stored,
  primary key (entry_id, version)
);
create view app.knowledge_head as
  select distinct on (entry_id) * from app.knowledge_revision order by entry_id, version desc;
create index knowledge_revision_search_idx on app.knowledge_revision using gin (search);

-- Business rules. rule_key is stable across scopes: a client row with the same
-- key overrides the agency row (client_id null). kind decides how params are
-- validated and used.
create table app.business_rule_revision (
  rule_key text not null check (rule_key ~ '^[a-z][a-z0-9_.-]{2,80}$'),
  client_id uuid references app.client_roster(client_id) on delete cascade,
  version integer not null check (version >= 1),
  kind text not null check (kind in ('answer','workflow','calculation')),
  -- A calculation's title is its canonical name, which may be 2 letters
  -- (calculation_name_valid); every other title needs 3.
  title text not null constraint business_rule_revision_title_check
    check (length(btrim(title)) between case when kind = 'calculation' then 2 else 3 end and 120),
  applies_when text not null check (length(applies_when) between 3 and 400),
  instruction text check (instruction is null or length(instruction) <= 1200),
  params jsonb,
  agents text[] not null default '{mother,account_analyst}',
  status text not null default 'active' check (status in ('active','retired')),
  restored_version integer,
  source_proposal_id uuid,
  migrated_from jsonb,
  author_id uuid references app.app_user(id),
  created_at timestamptz not null default clock_timestamp(),
  client_key uuid generated always as (coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid)) stored,
  primary key (rule_key, client_key, version),
  check (kind <> 'calculation' or (params is not null and app_private.calculation_rule_valid(params))),
  check (kind = 'calculation' or instruction is not null)
);
create view app.business_rule_head as
  select distinct on (rule_key, client_key) * from app.business_rule_revision
  order by rule_key, client_key, version desc;

-- Active client rows, plus active agency rows whose rule_key has no client row.
-- A retired client row is an override to "off" for that client only.
create function app_private.effective_rules(p_client uuid) returns setof app.business_rule_head
language sql stable set search_path = pg_catalog as $$
  select h.* from app.business_rule_head h
  where h.status = 'active' and (
    (p_client is not null and h.client_id = p_client)
    or (h.client_id is null and not exists (
      select from app.business_rule_head o
      where p_client is not null and o.client_id = p_client and o.rule_key = h.rule_key)))
  order by h.rule_key
$$;

-- Learning proposals. The MCP tool only ever inserts 'pending' rows; only the
-- approval endpoint writes a revision.
create table app.learning_proposal (
  id uuid primary key default gen_random_uuid(),
  target text not null check (target in ('prompt','knowledge','rule')),
  action text not null check (action in ('create','update','retire')),
  target_key text,
  client_id uuid references app.client_roster(client_id) on delete cascade,
  base_version integer,
  payload jsonb not null,
  reason text not null check (length(reason) between 3 and 600),
  conversation_id uuid references app.conversation(id) on delete set null,
  source_message_id uuid references app.message(id) on delete set null,
  proposed_by_agent_id text not null references app.agent(id),
  proposed_for_user_id uuid not null references app.app_user(id),
  status text not null default 'pending' check (status in ('pending','approved','declined','stale','undone')),
  decided_by uuid references app.app_user(id),
  decided_at timestamptz,
  -- The decider's optional reason for a decline, shown to those who may see the proposal.
  decline_note text check (decline_note is null or length(decline_note) <= 500),
  applied jsonb,
  undone_by uuid references app.app_user(id),
  undone_at timestamptz,
  created_at timestamptz not null default clock_timestamp()
);
create index learning_proposal_status_idx on app.learning_proposal (status, created_at desc);

alter table app.prompt_revision add constraint prompt_revision_source_proposal_fk
  foreign key (source_proposal_id) references app.learning_proposal(id) on delete set null;
alter table app.business_rule_revision add constraint business_rule_revision_source_proposal_fk
  foreign key (source_proposal_id) references app.learning_proposal(id) on delete set null;

-- Evidence: one row per successful data tool call in a run. Written by the MCP
-- server through a security definer function (53_context.sql, W2).
create table app.answer_evidence (
  id bigint generated always as identity primary key,
  run_id uuid not null references app.run(id) on delete cascade,
  card_id uuid not null references app.card(id) on delete cascade,
  conversation_id uuid references app.conversation(id) on delete cascade,
  agent_id text not null references app.agent(id),
  client_id uuid references app.client_roster(client_id) on delete cascade,
  tool text not null,
  args jsonb not null,
  period jsonb,
  digest text not null check (length(digest) <= 1500),
  created_at timestamptz not null default clock_timestamp()
);
create index answer_evidence_conversation_idx on app.answer_evidence (conversation_id, created_at);
create index answer_evidence_card_idx on app.answer_evidence (card_id);

-- Client reads that are not evidence: one row per successful call of a tool
-- that returns client data without being a data tool (describe_data,
-- read_board, get_card, read_client_group, knowledge, list_rules). A null
-- client_id means the read spanned the run's whole scope. Only the access
-- check of earlier turns reads it (53_context.sql).
create table app.client_read (
  id bigint generated always as identity primary key,
  run_id uuid not null references app.run(id) on delete cascade,
  card_id uuid not null references app.card(id) on delete cascade,
  client_id uuid references app.client_roster(client_id) on delete cascade,
  tool text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index client_read_card_idx on app.client_read (card_id);

-- app.message already has agent_id and card_id (0001_init.sql). Only the
-- visibility of delegated specialist answers is new.
alter table app.message add column if not exists visibility text not null default 'chat'
  check (visibility in ('chat','internal'));
