-- The API may validate a saved upload reference without reading source rows.
-- Match upload_rows in 35_uploads, including clients removed from Agent 1.
create or replace function app_private.artifact_upload_allowed(who uuid, actor text, cid uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists(select from app.user_client_access where user_id=who and client_id=cid)
    and app_private.upload_allowed(who,actor,cid)
$$;
revoke all on function app_private.artifact_upload_allowed(uuid,text,uuid) from public;
grant execute on function app_private.artifact_upload_allowed(uuid,text,uuid) to koup_agents_api;

-- Text can also summarize flexible queries or other specialist tools. A
-- flexible query has no saved row provenance, so check the card's whole scope
-- for disconnected accounts. Named report evidence is checked separately.
create or replace function app_private.artifact_tools_allowed(c app.card, rid uuid)
returns boolean language sql stable set search_path=pg_catalog as $$
  select not exists (
    select from app.run_event e
    where e.run_id=rid and e.type='tool.started' and e.data->>'name' not in ('booking_counts','report')
      and (not app_private.tool_allowed(c.acting_user_id,c.agent_id,e.data->>'name')
        or (e.data->>'name'='query_data' and exists(
          select from app_private.connection_inventory i
          where not i.available and (c.client_id is null or i.client_id=c.client_id)
            and (c.client_scope is null or i.client_id=any(c.client_scope))
            and exists(select from app.user_client_access u where u.user_id=c.acting_user_id and u.client_id=i.client_id)
        )))
  )
$$;
revoke all on function app_private.artifact_tools_allowed(app.card,uuid) from public;
grant execute on function app_private.artifact_tools_allowed(app.card,uuid) to koup_agents_api;
