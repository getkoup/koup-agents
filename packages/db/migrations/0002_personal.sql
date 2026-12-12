-- One private set of durable preferences per person, with stable defaults even before first edit.
alter table app.app_user
  add column persona_name text not null default 'Mira' check (length(btrim(persona_name)) between 1 and 40),
  add column persona_style text not null default 'Balanced' check (persona_style in ('Balanced','Concise','Detailed')),
  add column persona_instructions text not null default '' check (length(persona_instructions) <= 4000);

create table app.specialist_access (
  user_id uuid not null references app.app_user(id) on delete cascade,
  agent_id text not null references app.agent(id) on delete cascade,
  level smallint check (level in (0,1,2)), -- NULL inherits the team setting
  disabled_tools text[] not null default '{}',
  primary key(user_id,agent_id)
);
alter table app.agent_session add column access_fingerprint text;
create index if not exists card_user_live on app.card(acting_user_id,updated_at desc)
  where status in ('running','queued','waiting_child','waiting_human');

create table app.owner_options (
  singleton boolean primary key default true check(singleton),
  admin_can_assign boolean not null default false,
  access_revision bigint not null default 0
);
insert into app.owner_options(singleton) values (true);
