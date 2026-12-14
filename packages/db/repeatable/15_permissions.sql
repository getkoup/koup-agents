-- Resolve grants at time of use. A cloned specialist needs an explicit grant.
create or replace function app_private.agent_level(p_user uuid,p_agent text) returns integer
language sql stable security definer set search_path=pg_catalog as $$
 select coalesce((select case
    when not u.active or not a.enabled then 0
    when a.access_group is null then 0
    when u.can_kill_switch or u.role='system' then 2
    when a.id='mother' then greatest(coalesce(g.level,0),1)
    when x.level is not null then x.level
    when left(a.id,7)='custom_' then 0
    else coalesce(g.level,0) end
   from app.app_user u cross join app.agent a
   left join app.user_agent_access g on g.user_id=u.id and g.access_group=a.access_group
   left join app.specialist_access x on x.user_id=u.id and x.agent_id=a.id
   where u.id=p_user and a.id=p_agent),0)
$$;

create or replace function app_private.tool_allowed(p_user uuid,p_agent text,p_tool text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
 select exists (
   select 1 from app.agent_tool t
   join app.agent a on a.id=t.agent_id and a.enabled
   join app.app_user u on u.id=p_user and u.active
   left join app.specialist_access x on x.user_id=u.id and x.agent_id=a.id
   where a.id=p_agent and t.tool=p_tool and not (p_tool=any(coalesce(x.disabled_tools,'{}'::text[])))
     -- Mira intelligence tools are seeded in app.agent_tool but stay off until
     -- each owner ships its handler. Each owner deletes only its own line; the
     -- comment lines between them keep parallel merges free of conflicts.
     -- W2 (conversation memory):
     -- W3 (delegation): only the coordinator may ask a specialist (depth limit 1).
     and (p_tool<>'ask_specialist' or a.id='mother')
     -- Integration: Mira delegates with ask_specialist only; a stray row cannot bring route_to_agent back.
     and (p_tool<>'route_to_agent' or a.id<>'mother')
     -- W5 (knowledge and rules):
     -- W6 (learning):
     -- End of the intelligence tool gate.
     -- Both tool discovery and each call must respect the person's current
     -- Analyst grant for the same tool (booking_counts: the ordinary report).
     -- Mira's data reads are therefore never wider than the Analyst's.
     and case
       when p_tool='booking_counts' then a.id='mother' and u.role<>'system'
         and app_private.tool_allowed(p_user,'account_analyst','report')
       when a.id='mother' and p_tool in ('report','query_data','describe_data') then
         app_private.tool_allowed(p_user,'account_analyst',p_tool)
       else true end
     and (a.id='safety_reviewer' or app_private.agent_level(p_user,p_agent)>=
       case when p_tool in ('propose_change','post_to_client_group','confirm_change','complete_follow_up','submit_creative','submit_qc') then 2 else 1 end)
 )
$$;

-- "Test this prompt" (apps/runtime/src/prompt/test-run.ts): one run of an Owner's unsaved prompt draft. Its card
-- belongs to no conversation and has no parent. It never shows on a board or in card reads (card_visible), and its
-- run may only read (require_tool in 20_private.sql).
create or replace function app_private.prompt_test_card(c app.card) returns boolean
language sql immutable set search_path=pg_catalog as $$
  select coalesce(c.input ? 'prompt_test' and c.conversation_id is null and c.parent_card_id is null, false)
$$;

-- Private chat turns are visible to the requester, including when scoped to a shared client.
create or replace function app_private.card_visible(p_user uuid,c app.card) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
 select not app_private.prompt_test_card(c) and exists(select 1 from app.app_user u where u.id=p_user and u.active
   and (c.client_id is null or exists(select 1 from app.user_client_access m where m.user_id=p_user and m.client_id=c.client_id))
   and (c.conversation_id is null or
       (app_private.agent_level(p_user,c.agent_id)>0 and
        not exists(select from unnest(c.client_scope) client where not exists(
          select from app.user_client_access m where m.user_id=p_user and m.client_id=client))))
   and (c.acting_user_id=p_user or (c.conversation_id is null and c.client_id is not null
     and (c.kind='human_task' or not exists (select from app.card root where root.id=c.root_card_id and root.conversation_id is not null))
     and (u.can_kill_switch or app_private.agent_level(u.id,c.agent_id)>0))))
$$;

create or replace function app_private.card_access_ok(c app.card) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
 select exists(
   select 1 from app.app_user u join app.agent a on a.id=c.agent_id
   where u.id=c.acting_user_id and u.active and a.enabled
     and (c.client_id is null or exists(select 1 from app.user_client_access m where m.user_id=u.id and m.client_id=c.client_id))
     and (c.kind not in ('change_proposal','review') or exists(
       select from app.change_request cr join app.card proposal on proposal.id=cr.card_id
       where cr.id=c.change_request_id and cr.acting_user_id=u.id and cr.client_id=c.client_id
         and proposal.status in ('queued','running','waiting_child','waiting_human')
         and cr.status in ('submitted','reviewing','awaiting_approval','approved')
         and app_private.tool_allowed(u.id,cr.proposed_by_agent_id,'propose_change')))
     and (a.id in ('safety_reviewer','safety_check') or app_private.agent_level(u.id,a.id)>=
       case when c.kind='human_task' or c.input->>'intent'='assign' then 2 else 1 end)
     and (c.conversation_id is null or app_private.card_visible(u.id,c))
     and (c.kind<>'handoff' or c.parent_card_id is null or exists(
       select 1 from app.card parent where parent.id=c.parent_card_id
         and (parent.agent_id in ('qc_agent','image_ads','safety_check') or exists(
             select 1 from app.handoff_rule h where h.from_agent=parent.agent_id and h.to_agent=c.agent_id))))
 )
$$;


-- A transcript can contain multiple agents' messages and tool results. Don't
-- serve a partial transcript which could quote another turn's removed client.
create or replace function app_private.conversation_visible(p_user uuid,p_conversation uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists(select from app.conversation x join app.app_user u on u.id=x.user_id
    where x.id=p_conversation and x.user_id=p_user and u.active)
    and not exists(select from app.card c where c.conversation_id=p_conversation
      and not app_private.card_visible(p_user,c))
$$;
