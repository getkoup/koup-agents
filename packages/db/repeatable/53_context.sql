-- Conversation context and answer evidence (Mira intelligence build plan 3.1, 3.2, 3.4).
-- Owner: W2.
--
-- app_private.conversation_turns is the one access-checked reader of a
-- conversation. The runtime context pack (apps/runtime/src/context/pack.ts,
-- as koup_agents_api) and the conversation_history MCP tool (as
-- koup_ai_runtime, through app_mcp.conversation_history) both use it, so the
-- model can never read more through the tool than it was given in the pack.
--
-- Access is rechecked on every call, never taken from a stored session:
--   * the whole conversation must be visible to the acting user now
--     (app_private.conversation_visible);
--   * 'internal' rows are only shown to the agent that wrote them;
--   * a turn (the user's question, every card of its family and every answer
--     they produced) is hidden when it touched a client outside the current
--     scope (the card's client_scope, else the user's current clients), or when
--     any of its evidence no longer passes app_private.evidence_allowed (the
--     author's tool grant, the reading agent's grant and the report sources). A hidden turn keeps its place but its text becomes
--     '[earlier answer hidden: no current access]' and it carries no evidence.

-- Whether one evidence row may still reach p_recipient for p_user. Mirrors the
-- report reference recheck the chat used before (report-events.ts
-- permittedReports): the author's grant for the tool, the recipient's way to
-- obtain the same figures, and the report's sources. Client access is checked
-- by the caller against the card's scope.
-- p_at is when the evidence was recorded: a pinned calculation only matches a
-- revision that existed then (calculation_reference_allowed).
drop function if exists app_private.evidence_allowed(uuid,text,text,text,uuid,jsonb);
create or replace function app_private.evidence_allowed(p_user uuid, p_recipient text, p_agent text, p_tool text,
  p_client uuid, p_args jsonb, p_at timestamptz) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select app_private.tool_allowed(p_user,p_agent,p_tool)
    and (p_recipient is null or p_recipient=p_agent or case
      -- Mira obtains a specialist's figures by asking it (ask_specialist is her routing grant).
      when p_recipient='mother' then app_private.tool_allowed(p_user,'mother',
          case when p_tool='booking_counts' then 'booking_counts' else 'ask_specialist' end)
        and (p_args->'compare' is null or app_private.tool_allowed(p_user,'mother','ask_specialist'))
      else app_private.tool_allowed(p_user,p_recipient,case when p_tool='booking_counts' then 'report' else p_tool end)
        and (p_args->>'name' is distinct from 'record_list' or app_private.tool_allowed(p_user,p_recipient,'query_data')) end)
    and (p_client is null or case
      when p_tool='booking_counts' then app_private.connection_complete(p_client,'ghl')
      when p_tool<>'report' then true
      when p_args->>'name'='lead_quality' then app_private.connection_complete(p_client,'meta')
        and app_private.connection_complete(p_client,'ghl')
      when p_args->>'name' in ('ad_breakdown','creative_performance','client_summary','performance_review') then
        not exists(select from app.source_connection where platform in ('meta','ghl') and not enabled)
        and not exists(select from app_private.connection_inventory i where i.client_id=p_client
          and i.platform in ('meta','ghl') and not i.linked)
      when p_args->>'name'='square_payments' then app_private.square_report_allowed(p_client)
      -- Only while the exact pinned revision is still effective for this client.
      when p_args->>'name'='calculation' then app_private.calculation_reference_allowed(p_client,p_args,p_at)
      when p_args->>'name'='record_list' then app_private.tool_allowed(p_user,p_agent,'query_data')
        and app_private.connection_complete(p_client,case when p_args->>'entity'='contact' then 'ghl' else 'meta' end)
      when p_args->>'name' in ('booking_counts','booking_breakdown','lead_sources','speed_to_lead',
        'appointment_outcomes','stuck_opportunities') then app_private.connection_complete(p_client,'ghl')
      when p_args->>'name'='creative_uploads' then app_private.artifact_upload_allowed(p_user,p_agent,p_client)
      else true end)
$$;

-- Whether a read with no single client, made by card p_card, may hold a client
-- the current reader cannot see. Such a read covers every client the card
-- could see: its client_scope, or all of the user's clients when it has none
-- (then only an unscoped reader, whose p_allowed is all of the user's current
-- clients, may see it).
create or replace function app_private.scope_exceeds(p_card app.card, p_scope uuid[], p_allowed uuid[]) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select case when p_card.client_scope is null then p_scope is not null
    else not (p_card.client_scope <@ coalesce(p_allowed,'{}'::uuid[])) end
$$;

-- One row per message, newest first, with pos 1 for the newest. Messages are
-- ordered by turn: a turn starts at the user's question and holds every answer
-- to it, even an answer delivered after a later question was queued. p_anchor
-- is the question the current card answers: its turn and every later one are
-- never returned, except the anchor question itself when p_include_anchor (a
-- delegated or routed specialist, whose stdin carries a brief instead of the
-- user's words). p_before pages back for the tool. p_via is the agent that
-- owns the current turn when it differs from p_agent (the coordinator that
-- routed a specialist): earlier evidence must reach both of them.
drop function if exists app_private.conversation_turns(uuid,uuid,text,uuid[],uuid,boolean,uuid,integer);
drop function if exists app_private.conversation_turns(uuid,uuid,text,text,uuid[],uuid,boolean,uuid,integer);
create function app_private.conversation_turns(
  p_user uuid, p_conversation uuid, p_agent text, p_via text, p_scope uuid[],
  p_anchor uuid, p_include_anchor boolean, p_before uuid, p_limit integer)
returns table(pos bigint, message_id uuid, role text, agent_id text, at timestamptz, content text, hidden boolean, evidence jsonb)
language sql stable security definer set search_path=pg_catalog as $$
  with visible as (
    select app_private.conversation_visible(p_user,p_conversation) as ok
  ), allowed as (
    select coalesce(array_agg(m.client_id),'{}'::uuid[]) as clients
    from app.user_client_access m join app.app_user u on u.id=m.user_id and u.active
    where m.user_id=p_user and (p_scope is null or m.client_id=any(p_scope))
  ), rooted as (
    select m.*,
      case when m.role='user' then (
          select k.id from app.card k where k.conversation_id=m.conversation_id and k.parent_card_id is null
            and k.input->>'messageId'=m.id::text order by k.created_at,k.id limit 1)
        else (select coalesce(k.root_card_id,k.id) from app.card k where k.id=m.card_id and k.conversation_id=m.conversation_id)
      end as turn_root
    from app.message m cross join visible v
    where v.ok and m.conversation_id=p_conversation and m.role in ('user','assistant')
      and (m.visibility='chat' or (m.visibility='internal' and m.agent_id=p_agent))
  ), keyed as (
    select r.*,
      -- An answer sorts with its question; a message outside any turn sorts by its own time.
      coalesce(case when r.role='assistant' then (select q.created_at from app.card k join app.message q
        on q.conversation_id=r.conversation_id and q.id::text=k.input->>'messageId' and q.role='user'
        where k.id=r.turn_root) end, r.created_at) as turn_at,
      case when r.role='user' then 0 else 1 end as rank
    from rooted r
  ), anchor as (
    select k.turn_at, k.rank, k.created_at, k.id from keyed k where k.id=p_anchor
  ), page as (
    select k.turn_at, k.rank, k.created_at, k.id from keyed k where k.id=p_before
  ), msgs as (
    select m.* from keyed m
    where (p_anchor is null or exists(select from anchor a
        where (m.turn_at,m.rank,m.created_at,m.id)<(a.turn_at,a.rank,a.created_at,a.id)
          or (p_include_anchor and m.id=a.id)))
      and (p_before is null or exists(select from page b
        where (m.turn_at,m.rank,m.created_at,m.id)<(b.turn_at,b.rank,b.created_at,b.id)))
    order by m.turn_at desc, m.rank desc, m.created_at desc, m.id desc
    limit greatest(1,least(coalesce(p_limit,200),500))
  ), judged as (
    select m.*, m.turn_root is not null and (
        exists(select from app.card k where coalesce(k.root_card_id,k.id)=m.turn_root
          and k.client_id is not null and not (k.client_id=any((select clients from allowed)::uuid[])))
        -- Client data read outside the evidence tools (describe_data,
        -- read_board, get_card, read_client_group, knowledge, list_rules).
        or exists(select from app.client_read x join app.card k on k.id=x.card_id
          where coalesce(k.root_card_id,k.id)=m.turn_root and (
            (x.client_id is not null and not (x.client_id=any((select clients from allowed)::uuid[])))
            or (x.client_id is null and app_private.scope_exceeds(k,p_scope,(select clients from allowed)))))
        or exists(select from app.answer_evidence e join app.card k on k.id=e.card_id
          where coalesce(k.root_card_id,k.id)=m.turn_root
            and ((e.client_id is not null and not (e.client_id=any((select clients from allowed)::uuid[])))
              -- A read with no single client (a query_data view across
              -- clients) may hold any client its card could see.
              or (e.client_id is null and app_private.scope_exceeds(k,p_scope,(select clients from allowed)))
              or not app_private.evidence_allowed(p_user,p_agent,e.agent_id,e.tool,e.client_id,e.args,e.created_at)
              or (p_via is not null and p_via<>p_agent
                and not app_private.evidence_allowed(p_user,p_via,e.agent_id,e.tool,e.client_id,e.args,e.created_at))))
      ) as is_hidden
    from msgs m
  )
  select row_number() over (order by j.turn_at desc, j.rank desc, j.created_at desc, j.id desc),
    j.id, j.role::text, j.agent_id, j.created_at,
    case when j.is_hidden then '[earlier answer hidden: no current access]' else j.content end,
    j.is_hidden,
    case when j.role='assistant' and not j.is_hidden and j.card_id is not null then coalesce((
      select jsonb_agg(jsonb_build_object('tool',e.tool,'args',e.args,'client_id',e.client_id,
          'client_name',r.name,'period',e.period,'digest',e.digest) order by e.created_at,e.id)
      from app.answer_evidence e left join app.client_roster r on r.client_id=e.client_id
      where e.conversation_id=p_conversation and (
        -- An answer carries the reads of the run that wrote it, not of an earlier failed attempt.
        (e.card_id=j.card_id and (j.run_id is null or e.run_id=j.run_id)) or exists(
        -- A child's evidence belongs to this answer unless the child posted its own visible
        -- answer. A child run that did not succeed delivered nothing to this answer.
        select from app.card child join app.run cr on cr.id=e.run_id and cr.status='succeeded'
        where child.id=e.card_id and child.parent_card_id=j.card_id
          and not exists(select from app.message cm where cm.card_id=child.id and cm.role='assistant'
            and (cm.visibility='chat' or cm.agent_id=p_agent)))))
      ,'[]'::jsonb) else '[]'::jsonb end
  from judged j
  order by 1
$$;

-- The message a card answers: its own, or its root's for routed and delegated cards.
create or replace function app_private.card_anchor_message(p_card uuid) returns uuid
language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(
    case when c.input->>'messageId' ~ '^[0-9a-f-]{36}$' then (c.input->>'messageId')::uuid end,
    case when r.input->>'messageId' ~ '^[0-9a-f-]{36}$' then (r.input->>'messageId')::uuid end)
  from app.card c left join app.card r on r.id=c.root_card_id where c.id=p_card
$$;

-- Evidence hook, called by the MCP server after each successful data tool call
-- (packages/mcp/src/evidence.ts). Not an agent tool: it is not in TOOL_SPECS.
-- args: { tool, args, period, digest }.
create or replace function app_mcp.record_evidence(args jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare t app.run_token; v_tool text; v_args jsonb; v_client uuid; v_conversation uuid;
begin
  v_tool := app_private.arg_text(args,'tool',64,true);
  if v_tool not in ('report','booking_counts','query_data') then
    raise exception using errcode='P0001', message='INVALID: evidence is recorded for data tools only';
  end if;
  t := app_private.require_tool(v_tool);
  v_args := args->'args';
  if v_args is null or jsonb_typeof(v_args)<>'object' or length(v_args::text)>4000 then
    raise exception using errcode='P0001', message='INVALID: args must be an object of at most 4000 characters';
  end if;
  v_client := app_private.arg_uuid(v_args,'client_id',false);
  -- query_data names its client in an eq filter on client_id, not at the top
  -- level. A read with no such filter spans clients and records none; the
  -- turn is then bounded by its card's scope (conversation_turns).
  if v_client is null and v_tool='query_data' and jsonb_typeof(v_args->'filters')='array' then
    select (f->>'value')::uuid into v_client from jsonb_array_elements(v_args->'filters') f
    where f->>'column'='client_id' and f->>'op'='eq' and jsonb_typeof(f->'value')='string'
      and f->>'value' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    limit 1;
  end if;
  if v_client is not null then perform app_private.require_client(v_client); end if;
  select c.conversation_id into v_conversation from app.card c where c.id=t.card_id;
  insert into app.answer_evidence(run_id,card_id,conversation_id,agent_id,client_id,tool,args,period,digest)
  values (t.run_id,t.card_id,coalesce(v_conversation,t.conversation_id),t.agent_id,v_client,v_tool,v_args,
    case when jsonb_typeof(args->'period')='object' then args->'period' end,
    left(coalesce(args->>'digest',''),1500));
  return jsonb_build_object('ok',true);
end $$;

-- Client-read hook, called by the MCP server after a successful tool call that
-- reads client data but is not an evidence tool (packages/mcp/src/tools.ts
-- CLIENT_READ_TOOLS). args: { tool, client_id? }. client_id null means the
-- read spanned every client in the run's scope (read_board or describe_data
-- without a client). conversation_turns hides a turn whose reads reach a
-- client the later reader cannot see. Not an agent tool.
create or replace function app_mcp.record_client_read(args jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare t app.run_token; v_tool text; v_client uuid;
begin
  v_tool := app_private.arg_text(args,'tool',64,true);
  if v_tool not in ('describe_data','read_board','get_card','read_client_group','search_knowledge','get_knowledge','list_rules') then
    raise exception using errcode='P0001', message='INVALID: client reads are recorded for client data tools only';
  end if;
  t := app_private.require_tool(v_tool);
  v_client := app_private.arg_uuid(args,'client_id',false);
  if v_client is not null then perform app_private.require_client(v_client); end if;
  insert into app.client_read(run_id,card_id,client_id,tool) values (t.run_id,t.card_id,v_client,v_tool);
  return jsonb_build_object('ok',true);
end $$;

-- conversation_history tool: { before_message_id?, limit 1..20, include_evidence }.
-- Newest turns before before_message_id (default: before the current question), returned oldest first.
create or replace function app_mcp.conversation_history(args jsonb) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare t app.run_token; c app.card; v_before uuid; v_limit int; v_evidence boolean; v_rows jsonb; v_count int;
begin
  t := app_private.require_tool('conversation_history');
  select * into c from app.card where id=t.card_id;
  v_before := app_private.arg_uuid(args,'before_message_id',false);
  if jsonb_typeof(args->'limit') not in ('number','null') or jsonb_typeof(args->'include_evidence') not in ('boolean','null') then
    raise exception using errcode='P0001', message='INVALID: limit must be a number and include_evidence a boolean';
  end if;
  v_limit := coalesce((args->>'limit')::int,10);
  if v_limit<1 or v_limit>20 then raise exception using errcode='P0001', message='INVALID: limit must be 1 to 20'; end if;
  v_evidence := coalesce((args->>'include_evidence')::boolean,true);
  if c.conversation_id is null then return jsonb_build_object('turns','[]'::jsonb,'more',false); end if;
  with page as (
    select x.*, x.pos as n
    from app_private.conversation_turns(t.user_id,c.conversation_id,t.agent_id,
      (select r.agent_id from app.card r where r.id=coalesce(c.root_card_id,c.id)),t.client_scope,
      app_private.card_anchor_message(c.id),c.parent_card_id is not null,v_before,v_limit+1) x
  )
  select coalesce(jsonb_agg(jsonb_build_object('message_id',p.message_id,'role',p.role,'agent_id',p.agent_id,'at',p.at,
        'text',left(p.content,4000))
      || case when v_evidence and p.role='assistant' then jsonb_build_object('evidence',
        (select coalesce(jsonb_agg(ev - 'client_name'),'[]'::jsonb) from jsonb_array_elements(p.evidence) ev)) else '{}'::jsonb end
      order by p.pos desc) filter (where p.n<=v_limit),'[]'::jsonb), count(*)
    into v_rows, v_count
  from page p;
  return jsonb_build_object('turns',v_rows,'more',v_count>v_limit);
end $$;
