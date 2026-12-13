-- The API may validate a saved upload reference without reading source rows.
-- Match upload_rows in 35_uploads, including clients removed from Agent 1.
create or replace function app_private.artifact_upload_allowed(who uuid, actor text, cid uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists(select from app.user_client_access where user_id=who and client_id=cid)
    and app_private.tool_allowed(who,actor,'report')
    and (app_private.tool_allowed(who,'creative_head','report') or app_private.tool_allowed(who,'meta_manager','report'))
    and exists(select from src.client c left join src.agent_client_settings s on s.client_id=c.id
               where c.id=cid and c.status='active' and not coalesce(s.hidden,false))
$$;
revoke all on function app_private.artifact_upload_allowed(uuid,text,uuid) from public;
grant execute on function app_private.artifact_upload_allowed(uuid,text,uuid) to koup_agents_api;
