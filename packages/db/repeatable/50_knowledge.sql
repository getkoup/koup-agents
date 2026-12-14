-- Knowledge store and business rules for agents (plan sections 3.1 and 3.2; W5).
-- Each function is security definer in app_mcp, callable by koup_ai_runtime only
-- through the run token: require_tool checks the agent's grant and the run, and
-- a client_id must be in the run's scope (NOT_FOUND otherwise). Results carry
-- only active heads: agency rows plus rows for the one requested client.

-- One knowledge head as the tool entry shape (KnowledgeToolEntry).
-- Takes the row as jsonb so callers can pass a head row or a ranked subquery row.
drop function if exists app_private.knowledge_tool_entry(app.knowledge_head);
create or replace function app_private.knowledge_tool_entry(k jsonb) returns jsonb
language sql immutable set search_path = pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id', k->'entry_id', 'version', k->'version',
    'scope', case when k->>'client_id' is null then 'agency' else 'client' end, 'client_id', k->'client_id',
    'title', k->'title', 'body', k->'body', 'kind', k->'kind', 'locked', k->'locked'))
    || jsonb_build_object('tags', coalesce(k->'tags', '[]'::jsonb))
$$;

create or replace function app_mcp.search_knowledge(args jsonb) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare t app.run_token; v_query text; v_client uuid; v_limit int; v_ts tsquery; v_out jsonb;
begin
  t := app_private.require_tool('search_knowledge');
  v_query := btrim(app_private.arg_text(args, 'query', 200, true));
  if char_length(v_query) < 2 then perform app_private.fail('INVALID', 'query must be at least 2 characters'); end if;
  v_client := app_private.arg_uuid(args, 'client_id', false);
  if v_client is not null then perform app_private.require_client(v_client); end if;
  if args ? 'limit' and jsonb_typeof(args->'limit') <> 'null' then
    if jsonb_typeof(args->'limit') <> 'number' or (args->>'limit')::numeric not in (1,2,3,4,5,6,7,8) then
      perform app_private.fail('INVALID', 'limit must be an integer from 1 to 8');
    end if;
    v_limit := (args->>'limit')::int;
  else
    v_limit := 5;
  end if;
  v_ts := websearch_to_tsquery('english', v_query);
  -- Full-text match ranked by ts_rank_cd; a query of only stop words falls back
  -- to a title substring match so "CPL" or "ROAS" still finds the glossary.
  select coalesce(jsonb_agg(app_private.knowledge_tool_entry(to_jsonb(r) - 'search') order by r.rank desc, r.title), '[]'::jsonb) into v_out
  from (
    select k.*, case when numnode(v_ts) > 0 and k.search @@ v_ts then ts_rank_cd(k.search, v_ts) else 0 end as rank
    from app.knowledge_head k
    where k.status = 'active' and (k.client_id is null or k.client_id = v_client)
      and ((numnode(v_ts) > 0 and k.search @@ v_ts)
        or strpos(lower(k.title), lower(v_query)) > 0
        or lower(v_query) = any (select lower(x) from unnest(k.tags) x))
    order by rank desc, k.title
    limit v_limit
  ) r;
  return jsonb_build_object('entries', v_out);
end $$;

-- One entry by id, or SQL null when it is missing, retired or out of scope (the
-- handler turns that into an Unavailable NOT_FOUND result without aborting the
-- transaction).
create or replace function app_mcp.get_knowledge(args jsonb) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare t app.run_token; v_id uuid; k app.knowledge_head;
begin
  t := app_private.require_tool('get_knowledge');
  v_id := app_private.arg_uuid(args, 'id', true);
  select * into k from app.knowledge_head h where h.entry_id = v_id and h.status = 'active';
  if not found or (k.client_id is not null and not (k.client_id = any (app_private.acting_client_ids()))) then
    return null;
  end if;
  return app_private.knowledge_tool_entry(to_jsonb(k) - 'search');
end $$;

-- Effective rules for the calling agent: the client's active rows plus agency
-- rows it does not override (app_private.effective_rules), limited to rules
-- whose agents list includes the caller.
create or replace function app_mcp.list_rules(args jsonb) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare t app.run_token; v_client uuid; v_kind text;
begin
  t := app_private.require_tool('list_rules');
  v_client := app_private.arg_uuid(args, 'client_id', false);
  if v_client is not null then perform app_private.require_client(v_client); end if;
  v_kind := app_private.arg_text(args, 'kind', 20, false);
  if v_kind is not null and v_kind not in ('answer','workflow','calculation') then
    perform app_private.fail('INVALID', 'kind must be answer, workflow or calculation');
  end if;
  return jsonb_build_object('rules', coalesce((
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', r.rule_key, 'kind', r.kind,
        'scope', case when r.client_id is null then 'agency' else 'client' end, 'client_id', r.client_id,
        'version', r.version, 'title', r.title, 'applies_when', r.applies_when, 'instruction', r.instruction))
      || case when r.params is null then '{}'::jsonb else jsonb_build_object('params', r.params) end
      order by r.rule_key)
    from app_private.effective_rules(v_client) r
    where t.agent_id = any (r.agents) and (v_kind is null or r.kind = v_kind)), '[]'::jsonb));
end $$;

revoke all on function app_private.knowledge_tool_entry(jsonb) from public;
revoke all on function app_mcp.search_knowledge(jsonb) from public;
revoke all on function app_mcp.get_knowledge(jsonb) from public;
revoke all on function app_mcp.list_rules(jsonb) from public;
