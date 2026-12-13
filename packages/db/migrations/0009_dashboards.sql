-- A dashboard is a query recipe. No conversation text, credentials or report snapshots.
create table app.dashboard (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.app_user(id) on delete cascade,
  client_id uuid not null references app.client_roster(client_id) on delete cascade,
  period_days int not null check (period_days in (1,7,14,30)),
  focus text not null check (focus in ('overview','bookings','ads','sales')),
  everyone boolean not null default false,
  recipients uuid[] not null default '{}',
  revision int not null default 1,
  updated_at timestamptz not null default now(),
  check (cardinality(recipients) <= 200 and (not everyone or cardinality(recipients) = 0)),
  unique (user_id,client_id,period_days,focus)
);
create index dashboard_recent on app.dashboard (updated_at desc,id);
