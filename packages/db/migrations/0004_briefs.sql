-- Recurring client briefs: one private schedule per person and client, and the saved copies it produces.
-- Grants come from repeatable/90_grants.sql: koup_agents_api gets DML, koup_ai_runtime (the MCP role) gets nothing here.

create table app.brief (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.app_user(id) on delete cascade,               -- the recipient; every run uses this identity
  client_id uuid not null references app.client_roster(client_id) on delete cascade,
  days text not null check (days in ('daily', 'weekdays', 'monday')),
  local_time text not null check (local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),   -- wall clock in timezone
  timezone text not null check (length(timezone) between 3 and 64),                   -- IANA name, validated by the API
  period_days smallint not null default 7 check (period_days in (7, 14)),             -- compared with the same number of days before
  include_meta boolean not null default true,                                         -- wanted; still needs the recipient's access at run and read time
  include_sales boolean not null default true,
  status text not null default 'active' check (status in ('active', 'paused')),
  pause_reason text check (pause_reason in ('user', 'access')),                       -- 'access': paused by the system after a revocation
  next_run_at timestamptz,
  created_by_user_id uuid references app.app_user(id) on delete set null,
  updated_by_user_id uuid references app.app_user(id) on delete set null,             -- null when the system paused it
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'active') = (next_run_at is not null)),
  check ((status = 'paused') = (pause_reason is not null)),
  unique (user_id, client_id, days, local_time, timezone, period_days)
);
create index on app.brief (next_run_at) where status = 'active';
create index on app.brief (client_id);

create table app.brief_report (
  id uuid primary key default gen_random_uuid(),
  brief_id uuid not null references app.brief(id) on delete cascade,
  user_id uuid not null references app.app_user(id) on delete cascade,                -- the only person who may open it
  client_id uuid not null references app.client_roster(client_id) on delete cascade,
  trigger text not null check (trigger in ('schedule', 'manual')),
  scheduled_for timestamptz,                                                          -- the slot this copy answers
  requested_by_user_id uuid references app.app_user(id) on delete set null,
  status text not null default 'running' check (status in ('running', 'ready', 'failed')),
  content jsonb check (content is null or (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 262144)),
  error text check (length(error) <= 300),                                            -- a safe message, never source data
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  viewed_at timestamptz,
  check ((trigger = 'schedule') = (scheduled_for is not null)),
  check ((status = 'ready') = (content is not null)),
  check ((status = 'failed') = (error is not null)),
  check ((status = 'running') = (finished_at is null))
);
create unique index brief_report_slot on app.brief_report (brief_id, scheduled_for) where scheduled_for is not null;  -- a slot runs once
create unique index brief_report_one_running on app.brief_report (brief_id) where status = 'running';
create index on app.brief_report (brief_id, started_at desc);
create index on app.brief_report (user_id, client_id);
create index on app.brief_report (started_at) where status = 'running';
