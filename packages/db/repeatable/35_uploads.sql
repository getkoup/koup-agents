-- Agent 1 is independent of Meta delivery. Do not map identity, URL, review or raw note columns.
create foreign table if not exists src.agent_client_settings (client_id uuid, hidden boolean)
  server koup_copy options (schema_name 'public', table_name 'agent_client_settings');
create foreign table if not exists src.agent_task (id uuid, client_id uuid, title text, stage text, video_count int, offer text, offer_id uuid, variation_id uuid,
  assigned_date date, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agent_task');
create foreign table if not exists src.agent_task_variation (id uuid, name text)
  server koup_copy options (schema_name 'public', table_name 'agent_task_variation');
create foreign table if not exists src.agent_offer (id uuid, client_id uuid, name text, category_id uuid)
  server koup_copy options (schema_name 'public', table_name 'agent_offer');
create foreign table if not exists src.agent_offer_category (id uuid, client_id uuid, name text)
  server koup_copy options (schema_name 'public', table_name 'agent_offer_category');
create foreign table if not exists src.agent_ads_upload_task (task_id uuid, current_handoff_id uuid, stage text, is_active boolean, queued_at timestamptz, uploaded_at timestamptz,
  verification_state text, attention_code text, verified_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agent_ads_upload_task');
create foreign table if not exists src.agent_ads_upload_handoff (id uuid, task_id uuid, client_id uuid, invalidated_at timestamptz, offer_name text, category_name text,
  assigned_at timestamptz, due_at timestamptz, priority text)
  server koup_copy options (schema_name 'public', table_name 'agent_ads_upload_handoff');
create foreign table if not exists src.agent_task_assignment (task_id uuid, assignment_id uuid)
  server koup_copy options (schema_name 'public', table_name 'agent_task_assignment');
create foreign table if not exists src.agent_assignment (id uuid, client_id uuid, video_name text, status text, upload_status text)
  server koup_copy options (schema_name 'public', table_name 'agent_assignment');

-- Agent 1 preserves need_attention in the history after a retry succeeds or
-- a person verifies the upload. Such jobs leave the active board.
create or replace function app_private.upload_state(p_stage text, p_active boolean, p_verification text)
returns text language sql immutable set search_path = pg_catalog as $$
  select case
    when p_active then p_stage
    when p_stage='uploaded' or (p_stage='need_attention' and p_verification='verified') then 'uploaded'
    else 'untracked'
  end
$$;
revoke all on function app_private.upload_state(text,boolean,text) from public;
grant execute on function app_private.upload_state(text,boolean,text) to koup_agents_api;

-- A local specialist needs reporting access AND the person needs the Meta or Creative
-- reporting skill. No editor roster, personal assignments, raw notes or media links.
create or replace function app_private.upload_allowed(who uuid,actor text,cid uuid) returns boolean
language sql stable set search_path=pg_catalog as $$
  select who is not null and app_private.tool_allowed(who,actor,'report')
    and (app_private.tool_allowed(who,'creative_head','report') or app_private.tool_allowed(who,'meta_manager','report'))
    and (cid is null or exists(select from src.client c left join src.agent_client_settings s on s.client_id=c.id
                            where c.id=cid and c.status='active' and not coalesce(s.hidden,false)))
$$;

create or replace function app_private.upload_rows(p_client uuid, p_agent text, p_task uuid default null, p_offset int default 0)
returns table (
  id uuid, title text, stage text, variation text, offer text, category text, planned int, files int, created timestamptz,
  assigned date, completed timestamptz, upload text, queued timestamptz, due timestamptz, priority text,
  uploaded timestamptz, verification text, attention text, verified timestamptz, assets jsonb
) language plpgsql stable security definer set search_path = pg_catalog as $$
declare who uuid; actor text; token app.run_token;
begin
  if session_user = 'koup_ai_runtime' then
    token := app_private.require_tool('report');
    who := token.user_id;
    actor := token.agent_id;
  elsif session_user = 'koup_agents_api' then
    who := nullif(current_setting('app.acting_user',true),'')::uuid;
    actor := p_agent;
  end if;
  perform app_private.require_client(p_client);
  if not app_private.upload_allowed(who,actor,p_client) then
    raise exception using errcode='P0001', message='ACCESS_DENIED: Agent 1 reporting unavailable';
  end if;
  return query
  with tasks as materialized (
    select t.* from src.agent_task t where t.client_id=p_client and t.deleted_at is null
      and (p_task is null or t.id=p_task)
  ), joined as (
    select t.*,app_private.upload_state(u.stage,u.is_active,u.verification_state) as state,u.queued_at,u.uploaded_at,u.verification_state,u.attention_code,u.verified_at,
           h.category_name,h.offer_name,h.due_at,h.priority,
           coalesce(t.stage='done' and (u.is_active or u.stage <> 'in_queue') and h.invalidated_at is null
              and (u.current_handoff_id is null or h.id is not null),false) as tracked
    from tasks t
    left join src.agent_ads_upload_task u on u.task_id=t.id
    left join src.agent_ads_upload_handoff h on h.id=u.current_handoff_id and h.task_id=t.id and h.client_id=t.client_id
  )
  select t.id,app_private.mask_text(t.title,null),t.stage,app_private.mask_text(v.name,null),
    app_private.mask_text(coalesce(case when tracked then t.offer_name end,o.name,t.offer),null),
    app_private.mask_text(coalesce(case when tracked then t.category_name end,cat.name),null),
    t.video_count,(select count(*)::int from src.agent_task_assignment l where l.task_id=t.id),
    t.created_at,t.assigned_date,t.completed_at,
    case when tracked then t.state when t.stage <> 'done' then 'production' else 'untracked' end,
    case when tracked then t.queued_at end,case when tracked then t.due_at end,case when tracked then t.priority end,
    case when tracked then t.uploaded_at end,case when tracked then t.verification_state end,
    case when tracked then t.attention_code end,case when tracked then t.verified_at end,
    case when p_task is not null then (select jsonb_agg(x) from (
       select app_private.mask_text(a.video_name,null) as name,a.status,a.upload_status as upload
       from src.agent_task_assignment l left join src.agent_assignment a on a.id=l.assignment_id and a.client_id=t.client_id
       where l.task_id=t.id order by l.assignment_id limit 25 offset greatest(p_offset,0)
    ) x) end
  from joined t left join src.agent_task_variation v on v.id=t.variation_id
  left join src.agent_offer o on o.id=t.offer_id and o.client_id=t.client_id
  left join src.agent_offer_category cat on cat.id=o.category_id and cat.client_id=t.client_id;
end $$;
revoke all on function app_private.upload_rows(uuid,text,uuid,int) from public;
grant execute on function app_private.upload_rows(uuid,text,uuid,int) to koup_ai_runtime,koup_agents_api;
