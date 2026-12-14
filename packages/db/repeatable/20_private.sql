-- Helper functions in app_private. Re-applied on every migrate (create or replace).

-- SPEC 4.5, verbatim.
create or replace function app_private.acting_client_ids() returns uuid[]
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(array_agg(uca.client_id), '{}')
  from app.user_client_access uca
  where exists(select 1 from app.app_user u where u.id=uca.user_id and u.active)
    and ((session_user = 'koup_ai_runtime' and exists (
       select 1 from app.run_token t
       where t.token_hash = sha256(convert_to(coalesce(current_setting('app.run_token', true), ''), 'UTF8'))
         and t.expires_at > now() and t.revoked_at is null
         and (t.agent_id='safety_reviewer' or app_private.agent_level(t.user_id,t.agent_id)>0)
         and uca.user_id = t.user_id
         and (t.client_scope is null or uca.client_id = any (t.client_scope))))
    or
    (session_user = 'koup_agents_api'
       and uca.user_id = nullif(current_setting('app.acting_user', true), '')::uuid
       and (nullif(current_setting('app.client_scope', true), '') is null
            or uca.client_id = any (nullif(current_setting('app.client_scope', true), '')::uuid[]))))
$$;

-- Lane of a card (SPEC 4.7 "Lanes").
create or replace function app_private.card_lane(p_status app.card_status, p_not_before timestamptz) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when p_status = 'running' then 'running'
    when p_status in ('done', 'failed', 'cancelled') then 'done'
    when p_status = 'queued' and (p_not_before is null or p_not_before <= now()) then 'queued'
    else 'waiting' end
$$;

-- Text masking (SPEC 4.5): emails, phone-like runs, URLs, then every word (2+ chars) of the contact's name.
create or replace function app_private.mask_text(p_body text, p_full_name text) returns text
language plpgsql immutable set search_path = pg_catalog as $$
declare t text; w text;
begin
  if p_body is null then return null; end if;
  t := regexp_replace(p_body, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g');
  t := regexp_replace(t, '\+?\d[\d\s\u00a0\u2007\u202f().-]{6,}\d', '[phone]', 'g');
  t := regexp_replace(t, '(https?://|www\.)\S+', '[link]', 'gi');
  if p_full_name is not null then
    -- Name words are split on anything that is not a letter (handles "(Mike)", "J.R.", "Anne-Marie", emoji) and matched
    -- with letter/digit lookarounds instead of \m \M, so accented letters and punctuation next to the name still match.
    for w in select distinct x from regexp_split_to_table(p_full_name, '[^[:alpha:]]+') x where char_length(x) >= 2 loop
      t := regexp_replace(t, '(?<![[:alnum:]])' || w || '(?![[:alnum:]])', '[name]', 'gi');
    end loop;
  end if;
  return t;
end $$;

-- True when free text contains an email or phone-like run (used to refuse client-group posts).
create or replace function app_private.has_contact_pattern(p_body text) returns boolean
language sql immutable set search_path = pg_catalog as $$
  select p_body ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' or p_body ~ '\+?\d[\d\s().-]{6,}\d'
$$;

-- Error helper: errcode P0001, message "<CODE>: <text>".
create or replace function app_private.fail(p_code text, p_msg text) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  raise exception using errcode = 'P0001', message = p_code || ': ' || p_msg;
end $$;

-- Resolve the run token from current_setting('app.run_token'); TOKEN_INVALID if missing, expired or revoked.
create or replace function app_private.tok() returns app.run_token
language plpgsql stable security definer set search_path = pg_catalog as $$
declare t app.run_token;
begin
  select * into t from app.run_token r
  where r.token_hash = sha256(convert_to(coalesce(current_setting('app.run_token', true), ''), 'UTF8'))
    and r.expires_at > now() and r.revoked_at is null
    and exists(select 1 from app.card c where c.id=r.card_id and app_private.card_access_ok(c));
  if not found then
    raise exception using errcode = 'P0001', message = 'TOKEN_INVALID: run token is missing, expired or revoked';
  end if;
  return t;
end $$;

-- ACCESS_DENIED unless the token's agent has this tool in app.agent_tool.
create or replace function app_private.require_tool(p_tool text) returns app.run_token
language plpgsql stable security definer set search_path = pg_catalog as $$
declare t app.run_token;
begin
  t := app_private.tok();
  if not app_private.tool_allowed(t.user_id,t.agent_id,p_tool) then
    raise exception using errcode = 'P0001', message = 'ACCESS_DENIED: tool ' || p_tool || ' is not available to ' || t.agent_id;
  end if;
  -- A prompt test only reads: nothing it does may write, post, hand off, propose or ask another agent.
  if p_tool <> all (array['koup_context','list_clients','resolve_client','booking_counts','describe_data','query_data',
      'report','read_board','get_card','update_my_card','check_access','conversation_history','search_knowledge',
      'get_knowledge','list_rules','read_client_group'])
    and exists(select from app.card c where c.id=t.card_id and app_private.prompt_test_card(c)) then
    raise exception using errcode = 'P0001', message = 'ACCESS_DENIED: tool ' || p_tool || ' is not available while testing a prompt';
  end if;
  return t;
end $$;

-- NOT_FOUND (never ACCESS_DENIED) for any client outside the token's scope.
create or replace function app_private.require_client(p_client uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if p_client is null or not (p_client = any (app_private.acting_client_ids())) then
    raise exception using errcode = 'P0001', message = 'NOT_FOUND: client not found in your accounts';
  end if;
end $$;

create or replace function app_private.client_ref(p_client uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('client_id', r.client_id, 'ordinal', r.ordinal, 'name', r.name) from app.client_roster r where r.client_id = p_client
$$;

create or replace function app_private.root_origin(p_card uuid) returns app.card_origin
language sql stable security definer set search_path = pg_catalog as $$
  select r.origin from app.card c join app.card r on r.id = coalesce(c.root_card_id, c.id) where c.id = p_card
$$;

-- Origin for a child card: client_group sticks, otherwise handoff.
create or replace function app_private.child_origin(p_parent uuid) returns app.card_origin
language sql stable security definer set search_path = pg_catalog as $$
  select case when app_private.root_origin(p_parent) = 'client_group' then 'client_group'::app.card_origin else 'handoff'::app.card_origin end
$$;

create or replace function app_private.add_event(p_card uuid, p_type text, p_actor_kind text, p_actor_id text, p_data jsonb) returns void
language sql security definer set search_path = pg_catalog as $$
  insert into app.card_event (card_id, type, actor_kind, actor_id, data) values (p_card, p_type, p_actor_kind, p_actor_id, coalesce(p_data, '{}'::jsonb))
$$;

-- Create a child card. Identity is inherited from the parent; scope is exactly p_scope (never wider than the parent).
create or replace function app_private.spawn_card(
  p_parent uuid, p_agent text, p_kind app.card_kind, p_client uuid, p_title text, p_input jsonb, p_origin app.card_origin,
  p_scope uuid[], p_interactive boolean, p_conversation uuid, p_not_before timestamptz, p_actor_kind text, p_actor_id text
) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare par app.card; new_id uuid;
begin
  select * into par from app.card where id = p_parent;
  if app_private.agent_level(par.acting_user_id, p_agent) <
      (case when p_kind='human_task' or p_input->>'intent'='assign' then 2 else 1 end) then
    raise exception using errcode='P0001', message='ACCESS_DENIED: receiving specialist unavailable';
  end if;
  insert into app.card (kind, status, agent_id, client_id, title, input, origin, acting_user_id, client_scope, parent_card_id, root_card_id,
                        conversation_id, interactive, priority, not_before, daily_run_id, created_by_user_id)
  values (p_kind, 'queued', p_agent, p_client, left(p_title, 160), coalesce(p_input, '{}'::jsonb), p_origin, par.acting_user_id, p_scope,
          par.id, coalesce(par.root_card_id, par.id), p_conversation, p_interactive, case when p_interactive then 0 else 10 end,
          p_not_before, par.daily_run_id, par.created_by_user_id)
  returning id into new_id;
  perform app_private.add_event(new_id, 'created', p_actor_kind, p_actor_id, jsonb_build_object('parent_card_id', par.id, 'kind', p_kind, 'agent_id', p_agent));
  perform app_private.add_event(par.id, 'handoff', p_actor_kind, p_actor_id, jsonb_build_object('child_card_id', new_id, 'to_agent', p_agent, 'kind', p_kind));
  update app.card set status = 'waiting_child', updated_at = now() where id = par.id and status = 'running';
  return new_id;
end $$;

-- Follow-up outcome (used by the complete_follow_up tool and by POST /cards/:id/follow-up-outcome for a human).
-- helped -> client_liaison card with the client-safe message; not_helping -> account_analyst card; inconclusive_no_data -> nothing.
-- Returns {handoff_card_id}. A human actor also closes the follow-up card.
create or replace function app_private.follow_up_outcome(
  p_card uuid, p_verdict text, p_evidence text, p_client_message text, p_actor_kind text, p_actor_id text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare c app.card; child uuid; cr_id uuid; target text; brief text;
begin
  select * into c from app.card where id = p_card for update;
  if not found or c.kind <> 'follow_up' then
    raise exception using errcode = 'P0001', message = 'INVALID: not a follow_up card';
  end if;
  if p_verdict not in ('helped', 'not_helping', 'inconclusive_no_data') then
    raise exception using errcode = 'P0001', message = 'INVALID: verdict must be helped, not_helping or inconclusive_no_data';
  end if;
  if p_evidence is null or char_length(p_evidence) = 0 or char_length(p_evidence) > 1500 then
    raise exception using errcode = 'P0001', message = 'INVALID: evidence is required and must be at most 1500 characters';
  end if;
  if p_client_message is not null and char_length(p_client_message) > 600 then
    raise exception using errcode = 'P0001', message = 'INVALID: client_message must be at most 600 characters';
  end if;
  cr_id := nullif(c.input ->> 'change_request_id', '')::uuid;
  if p_verdict = 'helped' then
    if p_client_message is null or char_length(btrim(p_client_message)) = 0 then
      raise exception using errcode = 'P0001', message = 'INVALID: client_message is required when the verdict is helped';
    end if;
    target := 'client_liaison';
    brief := 'The change helped. Post this client-safe update to the client group: ' || p_client_message;
  elsif p_verdict = 'not_helping' then
    target := 'account_analyst';
    brief := 'A follow-up found that the change is not helping. Re-analyse the client. Evidence: ' || p_evidence;
  end if;
  if target is not null then
    child := app_private.spawn_card(c.id, target, 'handoff', c.client_id, case when target = 'client_liaison' then 'Tell the client: change helped' else 'Change not helping: re-analyse' end,
      jsonb_build_object('brief', brief, 'data', jsonb_build_object('change_request_id', cr_id, 'verdict', p_verdict, 'evidence', p_evidence)),
      app_private.child_origin(c.id), case when c.client_id is null then c.client_scope else array[c.client_id] end, false, null, null, p_actor_kind, p_actor_id);
  end if;
  update app.card set output = coalesce(output, '{}'::jsonb) || jsonb_build_object('outcome', jsonb_build_object('verdict', p_verdict, 'evidence', p_evidence)),
                      updated_at = now() where id = c.id;
  perform app_private.add_event(c.id, 'follow_up_outcome', p_actor_kind, p_actor_id,
    jsonb_build_object('verdict', p_verdict, 'evidence', p_evidence, 'handoff_card_id', child));
  if p_actor_kind = 'user' then
    update app.card set status = case when child is null then 'done'::app.card_status else 'waiting_child'::app.card_status end,
                        finished_at = case when child is null then now() else finished_at end, updated_at = now() where id = c.id;
  end if;
  return jsonb_build_object('handoff_card_id', child);
end $$;
