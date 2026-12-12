-- 0001_init: schemas, enums and app tables (docs/SPEC.md section 4.7, verbatim).
-- Runs once as koup_agents_owner (the migrate script does `set role koup_agents_owner`).
-- pgcrypto is created by the migrate script as superuser.
create schema app; create schema app_private; create schema app_mcp; create schema src; create schema src_pii; create schema koup_data;

create type app.user_role as enum ('system','owner','ops_manager','account_manager','media_buyer','creative_lead','sales_lead');
create type app.approval_power as enum ('none','own_clients','all');
create type app.agent_kind as enum ('ai','human','code');
create type app.access_group as enum ('front','analyst','meta','creative','sales','liaison','success');
create type app.card_kind as enum ('ticket','daily_run','question','client_message','handoff','change_proposal','review','follow_up','human_task');
create type app.card_status as enum ('queued','running','waiting_child','waiting_human','done','failed','cancelled');
create type app.card_origin as enum ('daily','user','client_group','handoff','follow_up','system');
create type app.change_status as enum ('submitted','blocked','reviewing','awaiting_approval','approved','rejected','expired','applied_simulated','confirmed','rolled_back_simulated');
create type app.approval_status as enum ('pending','approved','rejected','expired');
create type app.message_role as enum ('user','assistant','system');
create type app.run_status as enum ('starting','running','succeeded','failed','cancelled','timed_out');

create table app.app_user (
  id uuid primary key,
  handle text not null unique check (handle ~ '^[a-z0-9_]{2,32}$'),
  display_name text not null,
  role app.user_role not null,
  approval_power app.approval_power not null default 'none',
  can_kill_switch boolean not null default false,
  can_admin boolean not null default false,              -- edits settings, limits, access
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table app.client_roster (                          -- the 50 demo clients, ordinal 1..50
  ordinal int primary key check (ordinal between 1 and 50),
  client_id uuid not null unique,                         -- = src.client.id
  name text not null,
  currency text,
  service_area_cities text[] not null default '{}',      -- editable; seeded from top contact cities [A]
  added_at timestamptz not null default now()
);

create table app.agent (
  id text primary key,
  name text not null,
  kind app.agent_kind not null,
  access_group app.access_group,                          -- null = not user-facing (safety_check, safety_reviewer)
  hermes_profile text unique,                             -- null for human/code
  model text,
  reasoning_effort text check (reasoning_effort in ('low','medium','high','xhigh')),
  max_turns int not null default 12 check (max_turns between 1 and 40),
  timeout_ms int not null default 300000,
  enabled boolean not null default true,
  description text not null,
  sort int not null
);
create table app.agent_tool (agent_id text not null references app.agent(id), tool text not null, primary key (agent_id, tool));
create table app.handoff_rule (from_agent text not null references app.agent(id), to_agent text not null references app.agent(id), primary key (from_agent, to_agent));

create table app.user_agent_access (
  user_id uuid not null references app.app_user(id) on delete cascade,
  access_group app.access_group not null,
  level smallint not null check (level in (0,1,2)),       -- 0 none, 1 ask, 2 ask+assign
  primary key (user_id, access_group)
);
create table app.user_client_access (
  user_id uuid not null references app.app_user(id) on delete cascade,
  client_id uuid not null references app.client_roster(client_id) on delete cascade,
  primary key (user_id, client_id)
);

create table app.conversation (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.app_user(id),
  title text not null default 'New chat' check (length(title) <= 120),
  pinned_agent_id text references app.agent(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create index on app.conversation (user_id, updated_at desc);

create table app.message (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references app.conversation(id) on delete cascade,
  role app.message_role not null,
  agent_id text references app.agent(id),
  author_user_id uuid references app.app_user(id),
  run_id uuid,
  card_id uuid,
  content text not null check (length(content) <= 20000),
  created_at timestamptz not null default now()
);
create index on app.message (conversation_id, created_at);

create table app.agent_session (                           -- hermes session per (conversation, agent)
  conversation_id uuid not null references app.conversation(id) on delete cascade,
  agent_id text not null references app.agent(id),
  hermes_session_id text not null,
  updated_at timestamptz not null default now(),
  primary key (conversation_id, agent_id)
);

create table app.daily_run (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references app.client_roster(client_id),
  run_date date not null,                                  -- in KOUP_TIMEZONE
  triggered_by text not null check (triggered_by in ('cron','manual')),
  ticket_card_id uuid,
  created_at timestamptz not null default now(),
  unique (client_id, run_date)
);

create table app.card (
  id uuid primary key default gen_random_uuid(),
  kind app.card_kind not null,
  status app.card_status not null default 'queued',
  agent_id text not null references app.agent(id),         -- assignee (ai, human role or code)
  client_id uuid references app.client_roster(client_id),
  title text not null check (length(title) <= 160),
  input jsonb not null default '{}',
  output jsonb,
  progress text check (length(progress) <= 500),
  origin app.card_origin not null,
  acting_user_id uuid not null references app.app_user(id),
  client_scope uuid[] check (client_scope is null or cardinality(client_scope) between 1 and 50),
  parent_card_id uuid references app.card(id),
  root_card_id uuid references app.card(id),               -- null on roots
  conversation_id uuid references app.conversation(id),
  change_request_id uuid,
  daily_run_id uuid references app.daily_run(id),
  interactive boolean not null default false,              -- question / client_message
  priority smallint not null default 10,                   -- lower runs first; interactive = 0
  not_before timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  attempts smallint not null default 0,
  max_attempts smallint not null default 3,
  last_error text,
  created_by_user_id uuid references app.app_user(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index card_queue on app.card (interactive, priority, created_at) where status = 'queued';
create index on app.card (client_id, status);
create index on app.card (root_card_id);
create index on app.card (conversation_id);

create table app.card_event (
  id bigserial primary key,
  card_id uuid not null references app.card(id) on delete cascade,
  type text not null,   -- created|claimed|progress|finding|handoff|output|status|lease_lost|retry|error|review|approval|applied_simulated|watchdog|follow_up_outcome|note
  actor_kind text not null check (actor_kind in ('agent','user','system')),
  actor_id text,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on app.card_event (card_id, id);

create table app.run (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references app.card(id),
  agent_id text not null references app.agent(id),
  hermes_profile text not null,
  model text not null,
  reasoning_effort text,
  hermes_session_id text,
  resumed boolean not null default false,
  status app.run_status not null default 'starting',
  pid int,
  exit_code int,
  tokens jsonb,                                            -- {input,output,total,cache_read,cache_write}
  duration_ms int,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index on app.run (card_id);

create table app.run_event (                                -- persisted stream (section 7.3)
  seq bigserial primary key,
  run_id uuid references app.run(id),
  card_id uuid,
  conversation_id uuid,
  type text not null,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index on app.run_event (conversation_id, seq);

create table app.run_token (
  token_hash bytea primary key,                            -- sha256(utf8(token))
  run_id uuid not null unique references app.run(id),
  card_id uuid not null references app.card(id),
  agent_id text not null references app.agent(id),
  user_id uuid not null references app.app_user(id),       -- acting identity
  client_scope uuid[],
  conversation_id uuid,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,                         -- run timeout + 2 min
  revoked_at timestamptz
);

create table app.change_request (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references app.card(id),           -- the change_proposal card (agent safety_check)
  proposed_by_card_id uuid not null references app.card(id),
  proposed_by_agent_id text not null references app.agent(id),
  acting_user_id uuid not null references app.app_user(id),
  client_id uuid not null references app.client_roster(client_id),
  origin app.card_origin not null,                         -- inherited from root card; client_group forces a human
  steps jsonb not null,                                    -- ChangeStep[] (1..5)
  rationale text not null check (length(rationale) <= 2000),
  expected_effect text not null check (length(expected_effect) <= 1000),
  evaluation jsonb,                                        -- HardLimitEvaluation
  review jsonb,                                            -- ReviewVerdict
  needs_human boolean,
  status app.change_status not null default 'submitted',
  simulated_requests jsonb,                                -- SimulatedRequest[]
  applied_at timestamptz,
  confirmed_at timestamptz,
  watchdog_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on app.change_request (client_id, status);

create table app.simulated_entity_state (                  -- what Meta "would" now hold
  entity_type text not null check (entity_type in ('ad','ad_set','campaign')),
  entity_id uuid not null,
  field text not null check (field in ('status','daily_budget','targeting')),
  value jsonb not null,
  change_request_id uuid not null references app.change_request(id),
  applied_at timestamptz not null default now(),
  primary key (entity_type, entity_id, field)
);

create table app.approval (
  id uuid primary key default gen_random_uuid(),
  change_request_id uuid not null unique references app.change_request(id),
  status app.approval_status not null default 'pending',
  required_power app.approval_power not null check (required_power in ('own_clients','all')),
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_by_user_id uuid references app.app_user(id),
  decided_at timestamptz,
  note text check (length(note) <= 1000)
);

create table app.watchdog_check (
  id bigserial primary key,
  change_request_id uuid not null references app.change_request(id),
  checked_at timestamptz not null default now(),
  result text not null check (result in ('ok','no_new_data','tripped','skipped_kill_switch')),
  data jsonb not null default '{}'
);

create table app.client_group_message (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references app.client_roster(client_id),
  author_kind text not null check (author_kind in ('client','agent','staff')),
  author_label text not null,
  agent_id text references app.agent(id),
  author_user_id uuid references app.app_user(id),         -- staff typing "as the client" is recorded here
  run_id uuid,
  card_id uuid,
  body text not null check (length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index on app.client_group_message (client_id, created_at);

create table app.setting (
  key text primary key check (key in ('hard_limits','daily_run','kill_switch','data_as_of')),
  value jsonb not null,
  updated_by_user_id uuid references app.app_user(id),
  updated_at timestamptz not null default now()
);

create table app.audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_kind text not null check (actor_kind in ('user','agent','system')),
  actor_user_id uuid references app.app_user(id),
  agent_id text,
  action text not null,          -- sign_in|access_denied|route|card_create|approve|reject|apply_simulated|kill_switch|settings_update|access_update|watchdog_trip|client_group_post
  target_type text,
  target_id text,
  client_id uuid,
  outcome text not null check (outcome in ('allowed','denied','error','info')),
  details jsonb not null default '{}'
);
create index on app.audit_log (at desc);

-- Notifications (not in the spec text; additive). The runtime may LISTEN on these or poll.
create function app_private.notify_card() returns trigger language plpgsql as $$
begin
  perform pg_notify('koup_cards', new.id::text);
  return null;
end $$;
create trigger card_notify after insert or update on app.card for each row execute function app_private.notify_card();

create function app_private.notify_run_event() returns trigger language plpgsql as $$
begin
  perform pg_notify('koup_events', jsonb_build_object('seq', new.seq, 'conversationId', new.conversation_id)::text);
  return null;
end $$;
create trigger run_event_notify after insert on app.run_event for each row execute function app_private.notify_run_event();

-- Fast lookups used by the MCP functions and the sweep.
create index on app.card (parent_card_id);
create index on app.card (status, lease_expires_at);
create index on app.change_request (card_id);
create index on app.run_token (expires_at);
