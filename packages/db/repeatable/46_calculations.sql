-- Named calculations: scoped, read-only resolution of approved revisions. Only
-- approved revisions from migration 0018 are eligible. Never expose authors, proposals or history.

-- One client's effective heads: the client's latest revision overrides the
-- agency's unless it is a reset (SQL null), which inherits. A malformed
-- client override still wins here, so the caller fails closed instead of
-- falling back. API callers must separately authorize the person and client.
create or replace function app_private.calculation_effective(p_client uuid)
returns table(calc_name text, calc_source text, calc_version integer, calc_rule jsonb)
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  if p_client is null then return; end if;
  return query
    with heads as (
      select distinct on (r.client_id is null, r.name) r.client_id is null as agency, r.name, r.version,
        r.rule
      from app.calculation_revision r
      where (r.client_id is null or r.client_id = p_client)
      order by r.client_id is null, r.name, r.version desc, r.created_at desc
    ), picked as (
      select n.name, c.rule is not null as override, case when c.rule is not null then c.version else a.version end as version,
        coalesce(c.rule, a.rule) as rule
      from (select distinct h.name from heads h) n
      left join heads c on c.name = n.name and not c.agency
      left join heads a on a.name = n.name and a.agency
    )
    select p.name, case when p.override then 'client' else 'agency' end, p.version, p.rule
    from picked p where p.rule is not null
    order by p.name limit 40;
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
-- still effective for this client and its data sources remain switched on.
-- The caller must separately authorize the person, client and report grant.
create or replace function app_private.calculation_reference_allowed(p_client uuid, p_input jsonb)
returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$
declare metric text;
begin
  if jsonb_typeof(p_input->'calculation_version') is distinct from 'number' then return false; end if;
  select e.calc_rule->>'metric' into metric from app_private.calculation_effective(p_client) e
  where e.calc_name = p_input->>'calculation_name' and e.calc_source = p_input->>'calculation_source'
    and e.calc_version::numeric = (p_input->>'calculation_version')::numeric;
  if metric is null then return false; end if;
  if metric = 'collections' then return app_private.square_report_allowed(p_client); end if;
  if metric = 'booking_value' then return app_private.connection_complete(p_client,'ghl'); end if;
  -- Like ad_breakdown, partial sync is allowed, but a switched-off source is not.
  return not exists (select from app.source_connection where not enabled and (platform = 'meta'
      or (platform = 'ghl' and metric not in ('leads','cost_per_lead','spend'))))
    and not exists (select from app_private.connection_inventory i where i.client_id = p_client and not i.linked
      and (i.platform = 'meta' or (i.platform = 'ghl' and metric not in ('leads','cost_per_lead','spend'))));
end $$;

-- Each repeatable commits separately. On upgrade the MCP role already has
-- schema USAGE before 90_grants runs. No caller may bypass the scoped wrapper.
revoke all on function app_private.calculation_effective(uuid) from public;
revoke all on function app_private.calculation_reference_allowed(uuid,jsonb) from public;
revoke all on function app_mcp.calculation_rules(jsonb) from public;
