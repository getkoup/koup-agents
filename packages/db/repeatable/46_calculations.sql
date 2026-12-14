-- Named calculations: scoped, read-only resolution of approved revisions. Since
-- migration 0021 they are business rules of kind 'calculation' (title is the
-- name). Never expose authors, proposals or history.

-- One client's effective calculations, from app_private.effective_rules: a
-- client row overrides the agency row with the same key, and a retired client
-- row switches it off for that client. A malformed client override still wins
-- here, so the caller fails closed instead of falling back. API callers must
-- separately authorize the person and client.
create or replace function app_private.calculation_effective(p_client uuid)
returns table(calc_name text, calc_source text, calc_version integer, calc_rule jsonb)
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  if p_client is null then return; end if;
  return query
    select r.title, case when r.client_id is null then 'agency' else 'client' end, r.version, r.params
    from app_private.effective_rules(p_client) r
    where r.kind = 'calculation'
    order by r.title limit 40;
end $$;

-- The report reader's only view of named calculations. Requires the report
-- tool, the client in the run's scope and roster, and no other arguments.
create or replace function app_mcp.calculation_rules(args jsonb) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare cid uuid;
begin
  perform app_private.require_tool('report');
  cid := app_private.arg_uuid(args,'client_id',true);
  perform app_private.require_client(cid);
  if (select count(*) from jsonb_object_keys(args)) <> 1 then
    perform app_private.fail('INVALID','Pass client_id only.');
  end if;
  if not exists (select from app.client_roster where client_id = cid) then
    perform app_private.fail('NOT_FOUND','client not found in your accounts');
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('name',e.calc_name,'source',e.calc_source,
      'version',e.calc_version,'rule',e.calc_rule) order by e.calc_name)
    from app_private.calculation_effective(cid) e), '[]'::jsonb);
end $$;

-- API-only follow-up recheck. True only while the exact pinned revision is
-- still effective for this client, was created no later than the reference
-- (p_at, when the reference was made), and its data sources remain switched
-- on. The time check means a reference can only ever match the definition it
-- was made against: a reference pinned before the intelligence upgrade (0021
-- copied no legacy calculation) or before a rule was re-created under the same
-- name, source and version never matches the newer rule. A null p_at fails.
-- The caller must separately authorize the person, client and report grant.
drop function if exists app_private.calculation_reference_allowed(uuid,jsonb);
create or replace function app_private.calculation_reference_allowed(p_client uuid, p_input jsonb, p_at timestamptz)
returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$
declare metric text;
begin
  if p_at is null or jsonb_typeof(p_input->'calculation_version') is distinct from 'number' then return false; end if;
  if p_client is null then return false; end if;
  select r.params->>'metric' into metric from app_private.effective_rules(p_client) r
  where r.kind = 'calculation' and r.title = p_input->>'calculation_name'
    and case when r.client_id is null then 'agency' else 'client' end = p_input->>'calculation_source'
    and r.version::numeric = (p_input->>'calculation_version')::numeric
    and r.created_at <= p_at;
  if metric is null then return false; end if;
  if metric = 'collections' then return app_private.square_report_allowed(p_client); end if;
  if metric = 'booking_value' then return app_private.connection_complete(p_client,'ghl'); end if;
  -- Check account permissions, not sync freshness. Match the scoped
  -- clients view: an unavailable ad source also invalidates attribution.
  return exists (select from app_private.connection_coverage c where c.client_id = p_client
    and c.meta and (metric in ('leads','cost_per_lead','spend') or (c.ads and c.bookings)));
end $$;

-- Each repeatable commits separately. On upgrade the MCP role already has
-- schema USAGE before 90_grants runs. No caller may bypass the scoped wrapper.
revoke all on function app_private.calculation_effective(uuid) from public;
revoke all on function app_private.calculation_reference_allowed(uuid,jsonb,timestamptz) from public;
revoke all on function app_mcp.calculation_rules(jsonb) from public;
