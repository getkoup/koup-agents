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
create or replace function app_private.artifact_query_allowed(c app.card, source_view text, filters jsonb)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  with scope as (
    select unnest(case when c.client_id is null then c.client_scope else array[c.client_id] end) as cid
  ), accounts as (
    -- A remaining active account must not authorize a query explicitly
    -- restricted to an account that disappeared from the inventory.
    select lower(account) as id
    from jsonb_array_elements(case when jsonb_typeof(filters)='array' then filters end) f
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(f->'value')='array'
      then f->'value' else jsonb_build_array(f->'value') end) account
    where f->>'op' in ('eq','in') and (f->>'column'='source_account_id'
      or (source_view='source_accounts' and f->>'column'='id'))
  )
  select (filters is null or jsonb_typeof(filters)='array') and not exists (
    select from accounts a where not exists (
      select from app_private.connection_inventory i join scope on scope.cid=i.client_id
      where i.available and i.platform<>'ghl' and i.id::text=a.id
    )
  ) and coalesce(bool_and(coalesce(case
    when source_view in ('source_accounts','campaigns','ad_sets','ads','ad_creatives','ad_daily','leads') then ads
    when source_view in ('messages','appointments','opportunities','daily_bookings') then bookings
    when source_view='contacts' then bookings and meta
    when source_view in ('clients','attribution') then bookings and ads
    else false end,false)),false)
  from scope left join app_private.connection_coverage coverage on coverage.client_id=scope.cid
$$;
revoke all on function app_private.artifact_query_allowed(app.card,text,jsonb) from public;
grant execute on function app_private.artifact_query_allowed(app.card,text,jsonb) to koup_agents_api;

-- Named report evidence is checked separately.
create or replace function app_private.artifact_tools_allowed(c app.card, rid uuid)
returns boolean language sql stable set search_path=pg_catalog as $$
  select not exists (
    select from app.run_event e
    where e.run_id=rid and e.type='tool.started' and coalesce(e.data->>'name','') not in ('booking_counts','report')
      and (not app_private.tool_allowed(c.acting_user_id,c.agent_id,e.data->>'name')
        or (e.data->>'name'='query_data' and not app_private.artifact_query_allowed(
          c,e.data->'input'->>'view',e.data->'input'->'filters')))
  )
$$;
revoke all on function app_private.artifact_tools_allowed(app.card,uuid) from public;
grant execute on function app_private.artifact_tools_allowed(app.card,uuid) to koup_agents_api;
