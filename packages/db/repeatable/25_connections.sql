-- Inventory used by the admin API and as the basis of the scoped view
-- initplans. This view is deliberately outside koup_data. Neither agents nor
-- their query tool can enumerate other clients' accounts.
create or replace view app_private.connection_inventory as
select a.id, a.client_id, r.name as client_name, a.platform, a.name,
       coalesce(u.enabled, true) as linked, c.enabled and coalesce(u.enabled, true) as available
from (
  select s.id, s.client_id,
         case lower(s.platform)
           when 'facebook' then 'meta' when 'meta' then 'meta'
           when 'google' then 'google' when 'google_ads' then 'google'
           else 'other_ads'
         end as platform,
         coalesce(nullif(btrim(s.external_account_name), ''), s.platform || ' · ' || right(s.id::text, 8)) as name
  from src.agency_source_account s
  where s.status = 'active'
  union all
  select m.id, m.client_id, 'ghl', 'Location · ' || right(m.external_location_id, 8)
  from src.agency_integration_mapping m
  where m.provider = 'ghl'
) a
join app.client_roster r on r.client_id = a.client_id
join app.source_connection c on c.platform = a.platform
left join app.source_account_access u on u.account_id = a.id;
grant select on app_private.connection_inventory to koup_agents_api;

-- Unlike row-level account filters, these predicates are for previously
-- aggregated data where individual account IDs are no longer available.
create or replace view app_private.connection_coverage as
select client_id,
       bool_and(available) filter (where platform = 'ghl') as bookings,
       bool_and(available) filter (where platform = 'meta') as meta,
       bool_and(available) filter (where platform <> 'ghl') as ads
from app_private.connection_inventory
group by client_id;

-- API-only helpers. A caller must separately authorize the person and client.
-- "Available" permits a partial data set. "Complete" fails closed if any
-- contributing account is disabled or no account is present for that source.
create or replace function app_private.connection_available(p_client uuid, p_platform text)
returns boolean language sql stable set search_path = pg_catalog as $$
  select exists (select from app_private.connection_inventory i
                 where i.client_id = p_client and i.platform = p_platform and i.available)
$$;
create or replace function app_private.connection_complete(p_client uuid, p_platform text)
returns boolean language sql stable set search_path = pg_catalog as $$
  select coalesce(bool_and(i.available), false) from app_private.connection_inventory i
  where i.client_id = p_client and i.platform = p_platform
$$;
