-- The API may validate a saved upload reference without reading source rows.
-- Match upload_rows in 35_uploads, including clients removed from Agent 1.
create or replace function app_private.artifact_upload_allowed(who uuid, actor text, cid uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists(select from app.user_client_access where user_id=who and client_id=cid)
    and app_private.upload_allowed(who,actor,cid)
$$;
revoke all on function app_private.artifact_upload_allowed(uuid,text,uuid) from public;
grant execute on function app_private.artifact_upload_allowed(uuid,text,uuid) to koup_agents_api;

-- A flexible query has no row provenance. Require positive coverage for
-- its whole original scope, even when a deleted mapping or inactive account
-- has disappeared from the inventory. Unknown views fail closed.
create or replace function app_private.artifact_query_allowed(c app.card, source_view text)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(bool_and(coalesce(case
    when source_view in ('source_accounts','campaigns','ad_sets','ads','ad_creatives','ad_daily','leads') then ads
    when source_view in ('messages','appointments','opportunities','daily_bookings') then bookings
    when source_view='contacts' then bookings and meta
    when source_view in ('clients','attribution') then bookings and ads
    else false end,false)),false)
  from unnest(case when c.client_id is null then c.client_scope else array[c.client_id] end) cid
  left join app_private.connection_coverage coverage on coverage.client_id=cid
$$;
revoke all on function app_private.artifact_query_allowed(app.card,text) from public;
grant execute on function app_private.artifact_query_allowed(app.card,text) to koup_agents_api;

-- Named report evidence is checked separately.
create or replace function app_private.artifact_tools_allowed(c app.card, rid uuid)
returns boolean language sql stable set search_path=pg_catalog as $$
  select not exists (
    select from app.run_event e
    where e.run_id=rid and e.type='tool.started' and coalesce(e.data->>'name','') not in ('booking_counts','report')
      and (not app_private.tool_allowed(c.acting_user_id,c.agent_id,e.data->>'name')
        or (e.data->>'name'='query_data' and not app_private.artifact_query_allowed(c,e.data->'input'->>'view')))
  )
$$;
revoke all on function app_private.artifact_tools_allowed(app.card,uuid) from public;
grant execute on function app_private.artifact_tools_allowed(app.card,uuid) to koup_agents_api;

-- Search only the same short title shown in the library, never the body.
create or replace function app_private.artifact_title(content text)
returns text language sql immutable set search_path=pg_catalog as $$
  select coalesce(nullif(left(btrim(translate(regexp_replace(
    split_part(btrim(left(content,240),E' \t\r\n'),chr(10),1),'^#{1,6}[[:space:]]+',''),
    '*'||chr(96),'')),100),''),'Saved answer')
$$;
revoke all on function app_private.artifact_title(text) from public;
grant execute on function app_private.artifact_title(text) to koup_agents_api;
