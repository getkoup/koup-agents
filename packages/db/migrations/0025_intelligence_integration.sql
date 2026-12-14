-- Mira intelligence integration (after W1-W5). The seed skips agents that
-- already exist, so an upgraded database gets its tool rows here.
--
-- 1. The tools W2 and W5 made live, for Mira and the Account Analyst (the same
--    lists as packages/db/src/seed-data.ts AGENT_TOOLS). 0024 already added
--    Mira's data tools and ask_specialist.
insert into app.agent_tool (agent_id, tool)
select a.id, t.tool from app.agent a
cross join unnest(array['conversation_history','search_knowledge','get_knowledge','list_rules']) as t(tool)
where a.id in ('mother', 'account_analyst')
on conflict do nothing;

-- 2. Mira delegates with ask_specialist only. route_to_agent was her chat
--    routing tool; no other flow runs Mira (a daily ticket only waits for its
--    Analyst child), so the grant goes. The permission gate also refuses it.
--    A person who had switched off Mira's routing keeps it off: the switch now
--    names ask_specialist, which the coaching, report and evidence checks use
--    as Mira's routing grant.
update app.specialist_access
set disabled_tools = array(select distinct unnest(array_replace(disabled_tools, 'route_to_agent', 'ask_specialist')) order by 1)
where agent_id = 'mother' and 'route_to_agent' = any (disabled_tools);

delete from app.agent_tool where agent_id = 'mother' and tool = 'route_to_agent';

-- 3. "Use the agency default again". A client row with status 'inherited'
--    records that the client dropped its override: the agency row applies
--    again. 'retired' on a client row still means "off for this client".
--    Only client rows can be inherited; the history stays on the client key,
--    so an earlier override can be restored.
alter table app.business_rule_revision drop constraint if exists business_rule_revision_status_check;
alter table app.business_rule_revision add constraint business_rule_revision_status_check
  check (status in ('active','retired','inherited'));
alter table app.business_rule_revision drop constraint if exists business_rule_revision_inherited_client_check;
alter table app.business_rule_revision add constraint business_rule_revision_inherited_client_check
  check (status <> 'inherited' or client_id is not null);

-- Active client rows, plus active agency rows the client does not override.
-- An inherited client row is not an override.
create or replace function app_private.effective_rules(p_client uuid) returns setof app.business_rule_head
language sql stable set search_path = pg_catalog as $$
  select h.* from app.business_rule_head h
  where h.status = 'active' and (
    (p_client is not null and h.client_id = p_client)
    or (h.client_id is null and not exists (
      select from app.business_rule_head o
      where p_client is not null and o.client_id = p_client and o.rule_key = h.rule_key and o.status <> 'inherited')))
  order by h.rule_key
$$;
