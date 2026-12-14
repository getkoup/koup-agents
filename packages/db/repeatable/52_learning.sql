-- Learning proposals from corrections (build plan 3.1, 3.2, 3.6; W6).
--
-- app_mcp.propose_learning is the only thing a run can do with learning: it
-- validates the run token and the tool grant, checks the client scope, checks
-- the payload for its target, records the head version it was written against
-- (base_version), and inserts one 'pending' app.learning_proposal row. It
-- never writes a prompt, knowledge or rule revision. Only the approval
-- endpoint (apps/runtime/src/learning.ts) does, after an Owner (or, for a
-- client's knowledge and answer or workflow rules, an Admin with access to
-- that client) approves it. The runtime validates the payload again then.

-- Payload checks shared by propose_learning. Each raises INVALID with a
-- message the model can act on.
create or replace function app_private.learning_text(p jsonb, k text, p_min int, p_max int, p_required boolean) returns text
language plpgsql immutable set search_path = pg_catalog as $$
declare v text;
begin
  if p -> k is null or jsonb_typeof(p -> k) = 'null' then
    if p_required then perform app_private.fail('INVALID', 'payload.' || k || ' is required'); end if;
    return null;
  end if;
  if jsonb_typeof(p -> k) <> 'string' then perform app_private.fail('INVALID', 'payload.' || k || ' must be a string'); end if;
  v := p ->> k;
  if char_length(btrim(v)) < p_min or char_length(v) > p_max then
    perform app_private.fail('INVALID', 'payload.' || k || ' must be ' || p_min || ' to ' || p_max || ' characters');
  end if;
  return v;
end $$;

create or replace function app_private.learning_keys_only(p jsonb, p_keys text[]) returns void
language plpgsql immutable set search_path = pg_catalog as $$
begin
  if jsonb_typeof(p) <> 'object' then perform app_private.fail('INVALID', 'payload must be an object'); end if;
  if (p - p_keys) <> '{}'::jsonb then
    perform app_private.fail('INVALID', 'payload has unknown fields: ' ||
      (select string_agg(k, ', ' order by k) from jsonb_object_keys(p - p_keys) k) ||
      '. Allowed: ' || array_to_string(p_keys, ', '));
  end if;
end $$;

-- A string array of at most p_max items, each matching p_re.
create or replace function app_private.learning_list(p jsonb, k text, p_max int, p_re text) returns void
language plpgsql immutable set search_path = pg_catalog as $$
begin
  if p -> k is null or jsonb_typeof(p -> k) = 'null' then return; end if;
  if jsonb_typeof(p -> k) <> 'array' or jsonb_array_length(p -> k) > p_max
     or exists (select from jsonb_array_elements(p -> k) e where jsonb_typeof(e) <> 'string' or not (e #>> '{}') ~ p_re) then
    perform app_private.fail('INVALID', 'payload.' || k || ' must be a list of at most ' || p_max || ' short lower-case names');
  end if;
end $$;

create or replace function app_mcp.propose_learning(args jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  t app.run_token; v_conv uuid; v_started timestamptz;
  v_target text; v_action text; v_key text; v_client uuid; v_reason text; p jsonb;
  v_base int; v_store jsonb; v_summary text; v_id uuid;
  v_body text; v_find text; v_patch jsonb; v_at int;
  k app.knowledge_head; r app.business_rule_head; v_agency app.business_rule_head;
  v_kind text; v_title text;
begin
  t := app_private.require_tool('propose_learning');
  if (args - array['target','action','key','client_id','payload','reason']) <> '{}'::jsonb then
    perform app_private.fail('INVALID', 'Use target, action, key, client_id, payload and reason only');
  end if;
  -- Corrections come from a chat. A run with no conversation (daily, tickets) cannot propose.
  select c.conversation_id into v_conv from app.card c where c.id = t.card_id;
  if v_conv is null then
    perform app_private.fail('INVALID', 'propose_learning is only available in a chat, after a user correction');
  end if;
  v_target := app_private.arg_text(args, 'target', 20, true);
  v_action := app_private.arg_text(args, 'action', 20, true);
  if v_target not in ('prompt','knowledge','rule') then perform app_private.fail('INVALID', 'target must be prompt, knowledge or rule'); end if;
  if v_action not in ('create','update','retire') then perform app_private.fail('INVALID', 'action must be create, update or retire'); end if;
  v_key := nullif(btrim(coalesce(app_private.arg_text(args, 'key', 120, false), '')), '');
  v_client := app_private.arg_uuid(args, 'client_id', false);
  if v_client is not null then perform app_private.require_client(v_client); end if;
  v_reason := btrim(app_private.arg_text(args, 'reason', 600, true));
  if char_length(v_reason) < 3 then perform app_private.fail('INVALID', 'reason must be 3 to 600 characters'); end if;
  p := args -> 'payload';
  if p is null or jsonb_typeof(p) <> 'object' then perform app_private.fail('INVALID', 'payload must be an object'); end if;

  -- At most three proposals per run, so one turn cannot flood the Owner's inbox.
  select r0.started_at into v_started from app.run r0 where r0.id = t.run_id;
  if (select count(*) from app.learning_proposal l where l.conversation_id = v_conv
        and l.proposed_by_agent_id = t.agent_id and l.created_at >= v_started) >= 3 then
    perform app_private.fail('LIMIT', 'At most 3 proposals per answer. Tell the user what is waiting for approval');
  end if;

  if v_target = 'prompt' then
    -- { target: '_shared' | <your agent id>, body_patch: { find?, replace } | { append } }
    perform app_private.learning_keys_only(p, array['target','body_patch']);
    if v_action <> 'update' then perform app_private.fail('INVALID', 'a prompt can only be updated'); end if;
    if v_client is not null then perform app_private.fail('INVALID', 'prompts are agency-wide: leave client_id out'); end if;
    v_key := coalesce(v_key, app_private.learning_text(p, 'target', 1, 64, true));
    if v_key is distinct from app_private.learning_text(p, 'target', 1, 64, true) then
      perform app_private.fail('INVALID', 'key and payload.target must name the same prompt');
    end if;
    if v_key <> '_shared' and v_key <> t.agent_id then
      perform app_private.fail('INVALID', 'you can propose changes to the shared prompt (_shared) or your own prompt (' || t.agent_id || ') only');
    end if;
    select h.version, h.body into v_base, v_body from app.prompt_head h where h.target = v_key;
    if v_base is null then perform app_private.fail('NOT_FOUND', 'that prompt has no saved version'); end if;
    v_patch := p -> 'body_patch';
    if v_patch is null or jsonb_typeof(v_patch) <> 'object' then
      perform app_private.fail('INVALID', 'payload.body_patch must be { find, replace } or { append }');
    end if;
    if v_patch ? 'append' then
      perform app_private.learning_keys_only(v_patch, array['append']);
      v_body := case when btrim(v_body) = '' then '' else rtrim(v_body, E' \t\r\n') || E'\n\n' end
        || app_private.learning_text(v_patch, 'append', 1, 2000, true);
    else
      perform app_private.learning_keys_only(v_patch, array['find','replace']);
      v_find := app_private.learning_text(v_patch, 'find', 1, 2000, false);
      if v_find is null then
        -- No find: replace swaps the whole prompt (contract PromptLearningPayload). The Owner sees the full diff.
        v_body := app_private.learning_text(v_patch, 'replace', 1, 12000, true);
      else
      perform app_private.learning_text(v_patch, 'replace', 0, 4000, true);
      v_at := strpos(v_body, v_find);
      if v_at = 0 then perform app_private.fail('INVALID', 'body_patch.find does not occur in the current prompt'); end if;
      if strpos(substr(v_body, v_at + 1), v_find) > 0 then
        perform app_private.fail('INVALID', 'body_patch.find occurs more than once; quote more of the text');
      end if;
      v_body := left(v_body, v_at - 1) || (v_patch ->> 'replace') || substr(v_body, v_at + char_length(v_find));
      end if;
    end if;
    if char_length(v_body) > 12000 then perform app_private.fail('INVALID', 'the prompt would be longer than 12000 characters'); end if;
    -- The full body computed against base_version, so the Owner reviews exactly what would be saved.
    v_store := jsonb_build_object('target', v_key, 'body_patch', v_patch, 'body', v_body);
    v_summary := 'a change to the ' || case when v_key = '_shared' then 'shared' else v_key end || ' prompt';

  elsif v_target = 'knowledge' then
    if v_action = 'create' then
      if v_key is not null then perform app_private.fail('INVALID', 'leave key out to create a knowledge entry'); end if;
    else
      if v_key is null or v_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        perform app_private.fail('INVALID', 'key must be the knowledge entry id');
      end if;
      select * into k from app.knowledge_head h where h.entry_id = v_key::uuid;
      if not found or (k.client_id is not null and not (k.client_id = any (app_private.acting_client_ids()))) then
        perform app_private.fail('NOT_FOUND', 'no knowledge entry with that id is available to you');
      end if;
      if k.status <> 'active' then perform app_private.fail('INVALID', 'that entry is retired'); end if;
      if k.locked then perform app_private.fail('INVALID', 'that entry mirrors code and cannot be changed'); end if;
      if k.client_id is distinct from v_client then
        perform app_private.fail('INVALID', 'client_id must match the entry''s scope (' ||
          case when k.client_id is null then 'agency: leave client_id out' else 'client ' || k.client_id end || ')');
      end if;
      v_base := k.version;
    end if;
    if v_action = 'retire' then
      perform app_private.learning_keys_only(p, array[]::text[]);
      v_store := '{}'::jsonb;
      v_summary := 'retiring the knowledge entry "' || k.title || '"';
    else
      perform app_private.learning_keys_only(p, array['title','body','kind','tags']);
      v_title := btrim(app_private.learning_text(p, 'title', 3, 120, true));
      perform app_private.learning_text(p, 'body', 1, 2000, true);
      if app_private.learning_text(p, 'kind', 1, 20, true) not in ('definition','fact','procedure','glossary') then
        perform app_private.fail('INVALID', 'payload.kind must be definition, fact, procedure or glossary');
      end if;
      perform app_private.learning_list(p, 'tags', 8, '^[a-z0-9][a-z0-9_-]{0,31}$');
      v_store := p;
      v_summary := case when v_action = 'create' then 'a new knowledge entry "' else 'an update to the knowledge entry "' end || v_title || '"';
    end if;

  else -- rule
    if v_action = 'retire' then
      perform app_private.learning_keys_only(p, array[]::text[]);
      if v_key is null then perform app_private.fail('INVALID', 'key must be the rule key'); end if;
      select * into r from app.business_rule_head h where h.rule_key = v_key and h.client_id is not distinct from v_client;
      if found then
        if r.status = 'retired' then perform app_private.fail('INVALID', 'that rule is already off'); end if;
        v_base := r.version; v_kind := r.kind; v_title := r.title;
      else
        -- A client may switch off an agency rule it has no row for.
        select * into v_agency from app.business_rule_head h where h.rule_key = v_key and h.client_id is null;
        if v_client is null or v_agency.rule_key is null then perform app_private.fail('NOT_FOUND', 'no rule with that key'); end if;
        v_kind := v_agency.kind; v_title := v_agency.title;
      end if;
      v_store := '{}'::jsonb;
      v_summary := 'switching off the rule "' || v_title || '"';
    else
      perform app_private.learning_keys_only(p, array['kind','title','applies_when','instruction','params','agents']);
      v_kind := app_private.learning_text(p, 'kind', 1, 20, true);
      if v_kind not in ('answer','workflow','calculation') then
        perform app_private.fail('INVALID', 'payload.kind must be answer, workflow or calculation');
      end if;
      v_title := btrim(app_private.learning_text(p, 'title', 3, 120, true));
      perform app_private.learning_text(p, 'applies_when', 3, 400, true);
      perform app_private.learning_list(p, 'agents', 12, '^[a-z][a-z0-9_]{1,40}$');
      if p ? 'agents' and jsonb_typeof(p -> 'agents') = 'array' and jsonb_array_length(p -> 'agents') = 0 then
        perform app_private.fail('INVALID', 'payload.agents must name at least one agent');
      end if;
      if v_kind = 'calculation' then
        if not app_private.calculation_name_valid(v_title) then
          perform app_private.fail('INVALID', 'a calculation title is its name: 1 to 6 lower-case words');
        end if;
        if p -> 'params' is null or not app_private.calculation_rule_valid(p -> 'params') then
          perform app_private.fail('INVALID', 'payload.params is not a supported calculation');
        end if;
        if p ? 'instruction' then perform app_private.fail('INVALID', 'a calculation has params, not an instruction'); end if;
        if v_key is not null and v_key <> app_private.calculation_rule_key(v_title) then
          perform app_private.fail('INVALID', 'a calculation key follows from its name: ' || app_private.calculation_rule_key(v_title));
        end if;
        v_key := app_private.calculation_rule_key(v_title);
      else
        perform app_private.learning_text(p, 'instruction', 1, 1200, true);
        if p ? 'params' then perform app_private.fail('INVALID', 'only a calculation has params'); end if;
        if v_key is null then
          v_key := v_kind || '.' || coalesce(nullif(left(btrim(regexp_replace(lower(v_title), '[^a-z0-9]+', '_', 'g'), '_'), 60), ''),
            left(md5(v_title), 12));
        end if;
        if v_key !~ '^[a-z][a-z0-9_.-]{2,80}$' then
          perform app_private.fail('INVALID', 'key must use lower-case letters, digits, ".", "_" and "-" (3 to 81)');
        end if;
        if v_key like 'calc.%' then perform app_private.fail('INVALID', 'the calc. prefix is reserved for named calculations'); end if;
      end if;
      if exists (select from app.business_rule_head h where h.rule_key = v_key and h.kind <> v_kind) then
        perform app_private.fail('INVALID', 'that key already holds a rule of another kind');
      end if;
      select * into r from app.business_rule_head h where h.rule_key = v_key and h.client_id is not distinct from v_client;
      if v_action = 'create' and found then
        perform app_private.fail('INVALID', 'that rule already exists in this scope: use action update with key ' || v_key);
      end if;
      if v_action = 'update' then
        if not found then perform app_private.fail('NOT_FOUND', 'no rule with that key in this scope: use action create'); end if;
        v_base := r.version;
      end if;
      v_store := p;
      v_summary := case when v_action = 'create' then 'a new ' else 'an update to the ' end || v_kind || ' rule "' || v_title || '"';
    end if;
  end if;

  if v_client is not null then
    v_summary := v_summary || ' for ' || coalesce((select r0.name from app.client_roster r0 where r0.client_id = v_client), 'this client');
  else
    v_summary := v_summary || case when v_target = 'prompt' then '' else ' (agency-wide)' end;
  end if;

  -- The same change already waiting: point at it instead of adding a duplicate.
  select l.id into v_id from app.learning_proposal l
  where l.status = 'pending' and l.target = v_target and l.action = v_action
    and l.target_key is not distinct from v_key and l.client_id is not distinct from v_client and l.payload = v_store
  limit 1;
  if v_id is null then
    insert into app.learning_proposal (target, action, target_key, client_id, base_version, payload, reason,
      conversation_id, source_message_id, proposed_by_agent_id, proposed_for_user_id)
    values (v_target, v_action, v_key, v_client, v_base, v_store, v_reason,
      v_conv, app_private.card_anchor_message(t.card_id), t.agent_id, t.user_id)
    returning id into v_id;
  end if;
  return jsonb_build_object('status', 'proposed', 'proposal_id', v_id,
    'summary', 'Proposed ' || v_summary || '. Nothing changes until an Owner approves it.');
end $$;
