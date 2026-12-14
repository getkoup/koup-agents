-- Synchronous delegation from Mira to a specialist (ask_specialist).
-- Owner: W3 (Mira intelligence build plan, section 3.5).
--
-- ask_specialist_start creates a delegated child card for the caller's card and
-- commits it in its own transaction, so the dispatcher can claim it while the
-- MCP handler keeps polling ask_specialist_poll. Both functions are security
-- definer functions in app_mcp (callable by koup_ai_runtime through "grant
-- execute on all functions in schema app_mcp") and validate the run token with
-- app_private.require_tool. The child's answer is written by the dispatcher
-- (apps/runtime/src/delegation.ts) as an internal app.message.

-- Start. Reuses the route_to_agent authorization (app_private.access_check):
-- the target agent is allowed for the user, the client is within the caller's
-- scope and the person's grants, and the child card itself passes
-- card_access_ok. Every denial is an Unavailable NOT_PERMITTED result.
create or replace function app_mcp.ask_specialist_start(args jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare t app.run_token; v_agent text; v_client uuid; v_q text; chk jsonb; par app.card; cand app.card; v_id uuid;
        v_scope uuid[]; v_input jsonb; v_reason text; v_reply text;
begin
  t := app_private.require_tool('ask_specialist');
  v_agent := app_private.arg_text(args, 'agent_id', 64, true);
  v_client := app_private.arg_uuid(args, 'client_id', false);
  v_q := app_private.arg_text(args, 'question', 4000, true);
  select * into par from app.card where id = t.card_id;
  -- Depth 1: a delegated run never delegates again, whatever its grants say.
  -- Only the coordinator asks, only from a chat, and never more than four times per card.
  if t.agent_id <> 'mother' or coalesce(par.input ->> 'delegated', '') = 'true' or par.conversation_id is null then
    v_reason := 'depth';
    v_reply := 'Only the coordinator can ask a specialist from a chat.';
  elsif (select count(*) from app.card k where k.parent_card_id = par.id and k.input ->> 'delegated' = 'true') >= 4 then
    return jsonb_build_object('status', 'unavailable', 'because', jsonb_build_object('code', 'LIMIT',
      'message', 'This question already asked four specialists.', 'fix', 'Answer with what you have.'));
  elsif not exists (select from app.agent a where a.id = v_agent and a.kind = 'ai' and a.access_group is not null and a.id <> 'mother') then
    v_reason := 'agent_access';
    v_reply := 'That specialist cannot be asked.';
  else
    chk := app_private.access_check(t, v_agent, v_client, 'ask');
    if not (chk ->> 'allowed')::boolean then
      v_reason := chk ->> 'reason';
      v_reply := chk ->> 'reply';
    end if;
  end if;
  if v_reason is null then
    -- Scope: the named client, else the caller's scope carries over.
    v_scope := case when v_client is not null then array[v_client] else par.client_scope end;
    v_client := coalesce(v_client, case when cardinality(par.client_scope) = 1 then par.client_scope[1] end, par.client_id);
    -- The child must pass the same card checks the dispatcher applies before it runs.
    cand := par;
    cand.id := gen_random_uuid(); cand.kind := 'question'; cand.agent_id := v_agent; cand.client_id := v_client;
    cand.client_scope := v_scope; cand.parent_card_id := par.id; cand.root_card_id := coalesce(par.root_card_id, par.id);
    cand.change_request_id := null; cand.input := jsonb_build_object('intent', 'ask');
    if not app_private.card_access_ok(cand) then
      v_reason := 'client_access';
      v_reply := 'The specialist cannot work on that client for you.';
    end if;
  end if;
  if v_reason is not null then
    insert into app.audit_log (actor_kind, actor_user_id, agent_id, action, target_type, target_id, client_id, outcome, details)
    values ('agent', t.user_id, t.agent_id, 'access_denied', 'agent', v_agent, null, 'denied',
            jsonb_build_object('agentId', v_agent, 'intent', 'ask', 'reason', v_reason, 'tool', 'ask_specialist'));
    return jsonb_build_object('status', 'unavailable', 'because', jsonb_build_object('code', 'NOT_PERMITTED', 'message', v_reply,
      'fix', 'Answer with the data tools you have, or tell the person to ask an admin for access.'));
  end if;
  v_input := jsonb_build_object('text', v_q, 'intent', 'ask', 'delegated', true, 'from_agent', t.agent_id,
                                'source_card_id', par.id, 'parent_run_id', t.run_id)
             || case when par.input ? 'messageId' then jsonb_build_object('messageId', par.input -> 'messageId') else '{}'::jsonb end;
  v_id := app_private.spawn_card(par.id, v_agent, 'question', v_client, left(v_q, 120), v_input, par.origin, v_scope, true,
                                 par.conversation_id, null, 'agent', t.agent_id);
  -- spawn_card parks the parent in waiting_child. The coordinator keeps running and waits in the tool call.
  update app.card set status = 'running', updated_at = now() where id = par.id and status = 'waiting_child' and par.status = 'running';
  insert into app.audit_log (actor_kind, actor_user_id, agent_id, action, target_type, target_id, client_id, outcome, details)
  values ('agent', t.user_id, t.agent_id, 'route', 'card', v_id::text, v_client, 'allowed',
          jsonb_build_object('to_agent', v_agent, 'intent', 'ask', 'tool', 'ask_specialist'));
  return jsonb_build_object('status', 'started', 'card_id', v_id, 'agent_name', (select name from app.agent where id = v_agent));
end $$;

-- Poll. Only the run that started the child can read it. Returns
--   {status:'answered', answer, evidence}  once the internal answer is stored (or the card is done),
--   {status:'failed'|'cancelled', message} when the child ended without an answer,
--   {status:'cancelled', parent:true}      when the caller's own card was cancelled,
--   {status:'running'}                     otherwise.
-- With detach=true (the wait timed out) the child is marked so that its later
-- answer is posted to the chat instead of being stored internally.
create or replace function app_mcp.ask_specialist_poll(args jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare t app.run_token; v_card uuid; v_detach boolean; c app.card; par app.card; v_answer text; v_evidence jsonb; v_run uuid;
begin
  t := app_private.require_tool('ask_specialist');
  v_card := app_private.arg_uuid(args, 'card_id', true);
  v_detach := coalesce((args ->> 'detach')::boolean, false);
  if v_detach then
    -- Serialises with the dispatcher's finish, which locks the child before storing an internal answer.
    select * into c from app.card where id = v_card and parent_card_id = t.card_id and input ->> 'delegated' = 'true' for update;
  else
    select * into c from app.card where id = v_card and parent_card_id = t.card_id and input ->> 'delegated' = 'true';
  end if;
  if not found then raise exception using errcode = 'P0001', message = 'NOT_FOUND: no such delegated card'; end if;
  select * into par from app.card where id = t.card_id;
  -- The evidence returned is only that of the run which produced the answer: a failed or retried attempt on the
  -- same card may have read other data, and its reads never back this answer.
  select m.content, m.run_id into v_answer, v_run from app.message m
    where m.card_id = c.id and m.role = 'assistant' and m.visibility = 'internal' order by m.created_at desc limit 1;
  if v_answer is null and c.status = 'done' then
    v_answer := c.output ->> 'text';
    select r.id into v_run from app.run r where r.card_id = c.id and r.status = 'succeeded'
      order by r.finished_at desc nulls last, r.started_at desc limit 1;
  end if;
  if v_answer is not null then
    select coalesce(jsonb_agg(jsonb_build_object('tool', e.tool, 'args', e.args, 'client_id', e.client_id, 'period', e.period, 'digest', e.digest)
                    order by e.created_at, e.id), '[]'::jsonb)
      into v_evidence from app.answer_evidence e where e.card_id = c.id and e.run_id = v_run;
    return jsonb_build_object('status', 'answered', 'answer', v_answer, 'evidence', v_evidence);
  end if;
  if par.status = 'cancelled' then return jsonb_build_object('status', 'cancelled', 'parent', true); end if;
  if c.status in ('failed', 'cancelled') then
    return jsonb_build_object('status', c.status::text, 'message', coalesce(left(c.last_error, 300), 'The specialist stopped without an answer.'));
  end if;
  if v_detach then
    update app.card set output = coalesce(output, '{}'::jsonb) || '{"detached":true}'::jsonb, updated_at = now() where id = c.id;
  end if;
  return jsonb_build_object('status', 'running');
end $$;
