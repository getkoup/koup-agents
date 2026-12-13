-- Private to this app database and person. A null client is the personal
-- default. Never promote a deleted client's instructions to that default.
create table app.preference_revision (
  user_id uuid not null references app.app_user(id) on delete cascade,
  client_id uuid references app.client_roster(client_id) on delete cascade,
  version integer not null check (version >= 0),
  instructions text not null check (length(instructions) <= 4000),
  created_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct (user_id, client_id, version)
);
