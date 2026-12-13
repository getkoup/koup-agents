-- Square assignments are location-based and independent of the ad/GHL inventory.
create table app.optional_source_connection (
  platform text primary key,
  enabled boolean not null default true,
  updated_by uuid references app.app_user(id),
  updated_at timestamptz not null default now()
);
insert into app.optional_source_connection(platform) values ('square');
