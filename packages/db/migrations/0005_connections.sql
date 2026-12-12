-- Availability in Koup Agents only. A disabled source never changes a Platform
-- connection or its credentials. Account preferences survive switching the
-- entire source off and on again.
create table app.source_connection (
  platform text primary key check (platform in ('meta', 'google', 'other_ads', 'ghl')),
  enabled boolean not null default true,
  updated_by uuid references app.app_user(id),
  updated_at timestamptz not null default now()
);
insert into app.source_connection (platform) values ('meta'), ('google'), ('other_ads'), ('ghl');

-- The IDs come from the read-only copy. Do not add a foreign key to an FDW
-- table or copy any account credential, contact information or connector data.
create table app.source_account_access (
  account_id uuid primary key,
  enabled boolean not null,
  updated_by uuid not null references app.app_user(id),
  updated_at timestamptz not null default now()
);
