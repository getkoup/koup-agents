-- Owner agent studio: shared instructions, custom specialists, improvement history and proposals.
-- Grants come from repeatable/90_grants.sql: koup_agents_api gets DML, koup_ai_runtime (the MCP role) gets nothing here.

-- Custom specialists have unique logical profile names. At execution the
-- dispatcher resolves the installed profile through template_agent_id.
alter table app.agent
  add column instructions text not null default '' check (length(instructions) <= 6000),  -- shared, owner-edited, injected at run time
  add column template_agent_id text references app.agent(id),                              -- set on custom specialists only
  add column created_by_user_id uuid references app.app_user(id),
  add column config_version int not null default 0 check (config_version >= 0),            -- latest app.agent_revision.version
  add column updated_at timestamptz not null default now();

-- A custom specialist is always a chat-capable AI clone. It can never become a human, code or ungrouped (safety) role.
alter table app.agent add constraint agent_custom_shape check (
  (id ~ '^custom_[a-z0-9_]{3,56}$' and kind = 'ai' and template_agent_id is not null and template_agent_id not like 'custom\_%'
    and access_group is not null and access_group <> 'front' and hermes_profile is not null)
  or (id not like 'custom\_%' and template_agent_id is null)
);

-- Second line of defence behind the API: reserved functions stay with the built-in roles that own them.
alter table app.agent_tool add constraint agent_tool_custom_reserved check (
  agent_id not like 'custom\_%' or tool not in (
    'route_to_agent', 'check_access', 'propose_change', 'submit_review', 'confirm_change', 'complete_follow_up',
    'read_client_group', 'post_to_client_group', 'submit_creative', 'submit_qc')
);
-- Agents reach the safety gate and the front door through their own functions, never through a handoff.
alter table app.handoff_rule add constraint handoff_rule_targets check (
  from_agent <> to_agent and to_agent not in ('mother', 'safety_check', 'safety_reviewer')
);

-- Every saved configuration, complete enough to restore. Append-only.
create table app.agent_revision (
  id uuid primary key default gen_random_uuid(),
  agent_id text not null references app.agent(id),
  version int not null check (version >= 1),
  kind text not null check (kind in ('baseline', 'create', 'edit', 'suggestion', 'revert')),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  changed_fields text[] not null default '{}',
  note text check (length(note) <= 500),
  restored_version int,                                    -- set when kind = 'revert'
  created_by_user_id uuid references app.app_user(id),     -- null on a baseline (recorded automatically)
  created_at timestamptz not null default now(),
  unique (agent_id, version),
  check ((kind = 'revert') = (restored_version is not null))
);

-- Improvements proposed by people who use an agent. The owner accepts (with a reviewed edit) or declines.
create table app.agent_suggestion (
  id uuid primary key default gen_random_uuid(),
  agent_id text not null references app.agent(id),
  user_id uuid not null references app.app_user(id),
  text text not null check (length(btrim(text)) between 1 and 2000),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  review_note text check (length(review_note) <= 500),
  reviewed_by_user_id uuid references app.app_user(id),
  reviewed_at timestamptz,
  revision_id uuid references app.agent_revision(id),
  created_at timestamptz not null default now(),
  check ((status = 'pending') = (reviewed_at is null)),
  check ((status = 'accepted') = (revision_id is not null))
);
create index on app.agent_suggestion (status, created_at desc);
create index on app.agent_suggestion (user_id, created_at desc);
create index on app.agent_suggestion (agent_id, created_at desc);

-- Dashboard counts and work lists per agent.
create index on app.card (agent_id, created_at desc);
create index on app.card (finished_at desc) where finished_at is not null;
create index on app.run (agent_id, started_at desc);
create index on app.run (agent_id) where status in ('starting', 'running');
