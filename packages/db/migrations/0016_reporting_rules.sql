-- Owner-published presentation defaults for authorized chat reports. A null
-- client is the agency scope. Missing rows mean version 0 with no rule. Each
-- scope is append-only: a reset or restore of version 0 appends a null rule.
-- Rows hold only the three published choices, never teaching text or chats.
create table app.reporting_rule_revision (
  client_id uuid references app.client_roster(client_id) on delete cascade,
  version integer not null check (version >= 1),
  rule jsonb check (rule is null or (
    jsonb_typeof(rule) = 'object'
    and rule - array['order','includeCollections','separateDm'] = '{}'::jsonb
    and rule->>'order' in ('as_asked','booking_value_first','collections_first')
    and jsonb_typeof(rule->'includeCollections') = 'boolean'
    and (rule->>'order' <> 'collections_first' or rule->'includeCollections' = 'true'::jsonb)
    and jsonb_typeof(rule->'separateDm') = 'boolean') is true),
  restored_version integer check (restored_version is null or (restored_version >= 0 and restored_version < version)),
  created_at timestamptz not null default clock_timestamp(),
  author_id uuid not null references app.app_user(id),
  unique nulls not distinct (client_id, version)
);

create function app_private.reporting_rule_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'reporting rule revisions are append-only';
end $$;
create trigger reporting_rule_append_only before update on app.reporting_rule_revision
  for each row execute function app_private.reporting_rule_append_only();
