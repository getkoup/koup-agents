-- Owner-only projections. The seller can serve multiple clients. Only the location
-- assignment selects a ledger. No payment identifiers, buyer or credential columns.
create foreign table if not exists src.agency_square_connection (id uuid, environment text, status text)
  server koup_copy options (schema_name 'public', table_name 'agency_square_connection');
create foreign table if not exists src.agency_square_location (
  id text, client_id uuid, connection_id uuid, active integer, timezone text,
  assigned_at timestamptz, backfill_through timestamptz, last_synced_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agency_square_location');
create foreign table if not exists src.agency_square_payment (
  location_id text, created_at timestamptz, status text, currency text, amount bigint)
  server koup_copy options (schema_name 'public', table_name 'agency_square_payment');
create foreign table if not exists src.agency_square_refund (
  location_id text, created_at timestamptz, status text, currency text, amount bigint)
  server koup_copy options (schema_name 'public', table_name 'agency_square_refund');

-- Settings can probe access independently of the source switch. LIMIT 0 would
-- plan the local scan without checking the remote role. Never return source rows.
create or replace function app_private.square_accessible() returns boolean
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform * from src.agency_square_connection limit 1;
  perform * from src.agency_square_location limit 1;
  perform * from src.agency_square_payment limit 1;
  perform * from src.agency_square_refund limit 1;
  return true;
exception when insufficient_privilege or undefined_table or undefined_column then
  return false;
end $$;

-- Saved aggregates have no location filter. Only reuse them while the source
-- and every assigned production connection are still available. An API caller
-- must independently validate the person's report grant and client assignment.
create or replace function app_private.square_report_allowed(cid uuid) returns boolean
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  if not exists (select from app.optional_source_connection where platform='square' and enabled)
    then return false; end if;
  if not app_private.square_accessible() then return false; end if;
  return coalesce((
    select bool_and(coalesce(u.enabled,true))
    from src.agency_square_location l
    join src.agency_square_connection c on c.id=l.connection_id and c.environment='production'
    join src.client cl on cl.id=l.client_id and cl.status='active'
    left join src.agency_client_settings s on s.client_id=cl.id
    left join app.source_account_access u on u.account_id=c.id
    where l.client_id=cid and not coalesce(s.hidden,false)
  ),false);
end $$;

revoke all on function app_private.square_report_allowed(uuid) from public;
grant execute on function app_private.square_report_allowed(uuid) to koup_agents_api;

-- Without dates this returns assignment and sync coverage for scoped discovery only.
create or replace function app_mcp.square_payments(args jsonb) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog set timezone='UTC' as $$
declare
  cid uuid; first_day date; last_day date; ids text[]; zones jsonb;
  coverage jsonb; amounts jsonb; partial boolean;
begin
  perform app_private.require_tool('report');
  cid := app_private.arg_uuid(args,'client_id',true);
  perform app_private.require_client(cid);
  if args ? 'from' or args ? 'to' then
    first_day := app_private.arg_text(args,'from',10,true)::date;
    last_day := app_private.arg_text(args,'to',10,true)::date;
    if not isfinite(first_day) or not isfinite(last_day) or last_day < first_day or last_day-first_day >= 92 then
      perform app_private.fail('INVALID','Square requires 1 to 92 calendar days.');
    end if;
  end if;
  if not exists (select from app.optional_source_connection where platform='square' and enabled) then
    return '{"status":"disabled"}'::jsonb;
  end if;
  if not exists (select from src.client c left join src.agency_client_settings s on s.client_id=c.id
                 where c.id=cid and c.status='active' and not coalesce(s.hidden,false)) then
    perform app_private.fail('NOT_FOUND','Client unavailable.');
  end if;
  begin
    with assigned as materialized (
      select l.id,l.timezone,l.active,l.assigned_at,l.backfill_through,l.last_synced_at,c.status,coalesce(u.enabled,true) as enabled
      from src.agency_square_location l join src.agency_square_connection c on c.id=l.connection_id
      left join app.source_account_access u on u.account_id=c.id
      where l.client_id=cid and c.environment='production' limit 1000
    ), visible as (
      select *, (first_day::timestamp at time zone timezone) as starts,
        ((last_day+1)::timestamp at time zone timezone) as ends from assigned where enabled
    )
    select array_agg(id),jsonb_object_agg(id,timezone),
      jsonb_build_object('locations',count(*),'inactive',count(*) filter(where active<>1),
        'reconnect',count(*) filter(where status<>'active'),
        'backfilling',count(*) filter(where assigned_at is null or backfill_through is null or backfill_through<assigned_at),
        'unsynced',count(*) filter(where last_synced_at is null),
        'oldestSync',min(last_synced_at),'newestSync',max(last_synced_at),
        'disabledConnections',exists(select from assigned where not enabled),
        'beforeBackfill',count(*) filter(where starts < date_trunc('month',assigned_at)-interval '13 months'
          + (assigned_at-date_trunc('month',assigned_at))),
        'behind',count(*) filter(where last_synced_at<ends),
        'tooMany',(select count(*) from assigned)>=1000)
    into ids,zones,coverage from visible;
    if (coverage->>'tooMany')::boolean then perform app_private.fail('LIMIT','Too many Square locations.'); end if;
    if ids is null then
      return jsonb_build_object('status',case when (coverage->>'disabledConnections')::boolean
        then 'disabled_connections' else 'unassigned' end);
    end if;
    partial := (coverage->>'disabledConnections')::boolean or (coverage->>'inactive')::int>0
      or (coverage->>'reconnect')::int>0 or (coverage->>'backfilling')::int>0
      or (coverage->>'unsynced')::int>0 or (coverage->>'beforeBackfill')::int>0
      or (coverage->>'behind')::int>0;
    coverage := coverage - 'tooMany';
    if first_day is null then
      if not app_private.square_accessible() then return '{"status":"source_access_required"}'::jsonb; end if;
      return jsonb_build_object('status',case when partial then 'partial' else 'assigned' end,'coverage',coverage);
    end if;

    -- Filter by assigned IDs and coarse instants for FDW pushdown. The final
    -- window is each event's own location-local day, including DST transitions.
    with events as (
      select location_id,created_at,currency,amount,true as payment from src.agency_square_payment
      where location_id=any(ids) and status='COMPLETED' and created_at>=(first_day-1)::timestamptz
        and created_at<(last_day+2)::timestamptz and created_at<=now()
      union all
      select location_id,created_at,currency,amount,false from src.agency_square_refund
      where location_id=any(ids) and status='COMPLETED' and created_at>=(first_day-1)::timestamptz
        and created_at<(last_day+2)::timestamptz and created_at<=now()
    ), sums as (
      select upper(currency) as currency,count(*) filter(where payment) as payments,
        count(*) filter(where not payment) as refunds,coalesce(sum(amount) filter(where payment),0)::text as gross,
        coalesce(sum(amount) filter(where not payment),0)::text as refunded
      from events where (created_at at time zone (zones->>location_id))::date between first_day and last_day
      group by upper(currency) order by upper(currency) limit 21
    )
    select coalesce(jsonb_agg(sums order by currency),'[]') into amounts from sums;
    if jsonb_array_length(amounts)>20 then perform app_private.fail('LIMIT','Too many Square currencies.'); end if;
    return jsonb_build_object('status',case when partial then 'partial' else 'covered' end,
                              'coverage',coverage,'rows',amounts);
  exception
    when insufficient_privilege then return '{"status":"source_access_required"}'::jsonb;
    when undefined_table or undefined_column then return '{"status":"source_schema_unavailable"}'::jsonb;
    when invalid_parameter_value then return '{"status":"invalid_location_timezone"}'::jsonb;
  end;
end $$;
