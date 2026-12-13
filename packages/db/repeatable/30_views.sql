-- Masked, scoped, security-barrier views (SPEC 4.5). Replaced in place to preserve dependent grants and objects.
-- Macros expanded by the migrate script:
--   {{S_CLIENTS}}  scope: client ids visible to the caller            (one initplan, pushed down as $1::uuid[])
--   {{S_ACCOUNTS}} scope: locally enabled ad account ids of those clients
--   {{S_MAPPINGS}} scope: locally enabled GHL mapping ids of those clients
--   {{S_BOOKINGS}}, {{S_META}}, {{S_ATTRIBUTION}} scope: clients with full
--   coverage for pre-aggregated data that cannot be split by source account
-- now() / current_date are not pushed down to the remote side; callers bind literal dates.


create or replace view koup_data.clients with (security_barrier) as
select r.client_id, r.ordinal, r.name, c.slug, c.status::text as status, s.daily_booking_goal, s.budget, r.currency,
       coalesce((select reporting_timezone from src.agency_setting where id=1), 'UTC') as reporting_timezone,
       coalesce(coverage.ads and coverage.bookings, false) as attribution_available,
       coalesce(coverage.meta, false) as meta_complete, coalesce(coverage.bookings, false) as ghl_complete
from app.client_roster r
left join app_private.connection_coverage coverage on coverage.client_id = r.client_id
join src.client c on c.id = r.client_id and c.id = any ({{S_CLIENTS}})
left join src.agency_client_settings s on s.client_id = r.client_id and s.client_id = any ({{S_CLIENTS}})
where r.client_id = any ({{S_CLIENTS}});

create or replace view koup_data.source_accounts with (security_barrier) as
select sa.id, sa.client_id, sa.platform, sa.data_provider, sa.connector, sa.external_account_id, sa.external_account_name, sa.status, sa.last_synced_at
from src.agency_source_account sa
where sa.id = any ({{S_ACCOUNTS}});

-- Windsor uses facebook_leads for form submissions and facebook for ad delivery.
create or replace view koup_data.meta_spend_accounts with (security_barrier) as
select id,client_id,last_synced_at from koup_data.source_accounts
where lower(platform) in ('facebook','meta') and data_provider='windsor' and connector='facebook';

create or replace view koup_data.campaigns with (security_barrier) as
select c.id, sa.client_id, c.source_account_id, c.external_id, c.name, c.objective, c.campaign_type, c.status, c.daily_budget
from src.agency_campaign c
join src.agency_source_account sa on sa.id = c.source_account_id
where c.source_account_id = any ({{S_ACCOUNTS}});

create or replace view koup_data.ad_sets with (security_barrier) as
select g.id, sa.client_id, g.campaign_id, g.external_id, g.name, g.status, g.daily_budget
from src.agency_ad_group g
join src.agency_campaign c on c.id = g.campaign_id
join src.agency_source_account sa on sa.id = c.source_account_id
where c.source_account_id = any ({{S_ACCOUNTS}});

create or replace view koup_data.ads with (security_barrier) as
select a.id, sa.client_id, a.ad_group_id as ad_set_id, g.campaign_id, a.external_id, a.name, a.status
from src.agency_ad a
join src.agency_ad_group g on g.id = a.ad_group_id
join src.agency_campaign c on c.id = g.campaign_id
join src.agency_source_account sa on sa.id = c.source_account_id
where c.source_account_id = any ({{S_ACCOUNTS}});

create or replace view koup_data.ad_creatives with (security_barrier) as
select cr.ad_id, sa.client_id, cr.title, cr.body, cr.call_to_action_type, cr.link_url
from src.agency_ad_creative cr
join src.agency_source_account sa on sa.id = cr.source_account_id
where cr.source_account_id = any ({{S_ACCOUNTS}});

create or replace view koup_data.ad_daily with (security_barrier) as
select sa.client_id, p.date, p.currency, p.campaign_id, p.ad_group_id as ad_set_id, p.ad_id, p.spend, p.impressions, p.reach, p.clicks,
       p.link_clicks, p.conversions, p.leads, p.messaging_conversations, p.meta_lead_forms, p.cpc, p.ctr,
       p.source_account_id,
       -- Koup Platform Advanced Analytics, server/metaLeads.ts. One shared selector
       -- picks exactly one counter per row. Never add counters or infer by count.
       case b.source when 'dm' then coalesce(p.messaging_conversations,0)
            when 'website' then coalesce(p.leads,0) else coalesce(p.meta_lead_forms,0) end as reported_leads,
       b.source as reported_lead_source
from src.agency_ad_performance_daily p
join src.agency_source_account sa on sa.id = p.source_account_id
left join src.agency_campaign c on c.id = p.campaign_id and c.source_account_id = p.source_account_id
left join src.agency_ad_group g on g.campaign_id=c.id and g.id=p.ad_group_id
cross join lateral (select
       case when coalesce(c.name,'') ~* '(^|[^a-z])dm([^a-z]|$)' then 'dm'
            when coalesce(g.destination_type='WEBSITE' or (g.destination_type='UNDEFINED'
                    and coalesce(c.objective,'') in ('OUTCOME_LEADS','LEAD_GENERATION') and coalesce(p.meta_lead_forms,0)=0),
                    coalesce(c.name,'') ~* '(landing|website|(^|[^a-z])lp([^a-z]|$))') then 'website'
            else 'form' end as source) b
where p.source_account_id = any ({{S_ACCOUNTS}});

-- Location comes from the lead-form answers (owner-only src_pii table). Only two derived values leave it:
--   area_answer: 'yes' / 'no' to the form question "do you live in or near <area>?" (null when not asked or blank)
--   city: the answer to a "which city / town do you live in" question, masked and capped at 40 characters.
create or replace view koup_data.leads with (security_barrier) as
select l.id, sa.client_id, l.source_account_id, l.campaign_id, l.ad_group_id as ad_set_id, l.ad_id, l.lead_form_id, l.occurred_at,
       (select case when lower(btrim(e.v)) like 'yes%' then 'yes' when lower(btrim(e.v)) like 'no%' then 'no' end
          from jsonb_each_text(case when jsonb_typeof(pii.form_answers) = 'object' then pii.form_answers else '{}'::jsonb end) e(k, v)
          where e.k ~ '(live|located|based)_?(in|near|with)' and e.k !~ '^(what|which|where)' and lower(btrim(e.v)) ~ '^(yes|no)'
          limit 1) as area_answer,
       (select left(initcap(btrim(app_private.mask_text(e.v, null))), 40)
          from jsonb_each_text(case when jsonb_typeof(pii.form_answers) = 'object' then pii.form_answers else '{}'::jsonb end) e(k, v)
          where e.k ~ '^(city|town|what_?town_?city|what_?city|which_?city|what_?city_?do_?you_?live|whatcityareyoulocatedin|what_city_do_you_live_in)'
            and btrim(e.v) <> '' and char_length(btrim(e.v)) <= 60
          limit 1) as city
from src.agency_lead l
join src.agency_source_account sa on sa.id = l.source_account_id
left join src_pii.agency_lead_masking pii on pii.id = l.id and pii.source_account_id = any ({{S_ACCOUNTS}})
where l.source_account_id = any ({{S_ACCOUNTS}});

-- City, state and country come from the owner-only src_pii table; the raw payload itself is never exposed.
-- Internal reply matching only. Hash the fixed-width mapping UUID and exact external ID together.
-- Keep the original contact_key and public tool columns unchanged.
create or replace view koup_data.contacts with (security_barrier) as
select c.id, m.client_id, md5(c.external_id) as contact_key, c.source,
       case when m.client_id = any ({{S_META}}) then c.first_touch_meta_campaign_id end as first_touch_meta_campaign_id,
       case when m.client_id = any ({{S_META}}) then c.first_touch_meta_ad_id end as first_touch_meta_ad_id, c.tags,
       pii.raw_payload ->> 'city' as city, pii.raw_payload ->> 'state' as state, pii.raw_payload ->> 'country' as country,
       c.provider_created_at as created_at,
       case when c.external_id ~ '[^[:space:]]'
            then sha256(uuid_send(c.integration_mapping_id) || convert_to(c.external_id, 'UTF8')) end as reply_key
from src.agency_ghl_contact c
join src.agency_integration_mapping m on m.id = c.integration_mapping_id
left join src_pii.agency_ghl_contact_masking pii on pii.id = c.id and pii.integration_mapping_id = any ({{S_MAPPINGS}})
where c.integration_mapping_id = any ({{S_MAPPINGS}});

create or replace view koup_data.messages with (security_barrier) as
select g.id, g.client_id, md5(g.contact_external_id) as contact_key, md5(g.conversation_external_id) as conversation_key,
       g.direction, g.message_type, g.source, md5(g.external_user_id) as staff_key, g.date_added, g.status,
       app_private.mask_text(g.body, pii.full_name) as body_masked,
       case when g.contact_external_id ~ '[^[:space:]]'
            then sha256(uuid_send(g.integration_mapping_id) || convert_to(g.contact_external_id, 'UTF8')) end as reply_key
from src.agency_ghl_analytics_message g
left join src_pii.agency_ghl_contact_masking pii
  on pii.integration_mapping_id = g.integration_mapping_id and pii.external_id = g.contact_external_id
  and pii.integration_mapping_id = any ({{S_MAPPINGS}})
where g.integration_mapping_id = any ({{S_MAPPINGS}});

-- A client clock is reliable only when every assigned GHL location is enabled
-- and supplies the same zone. Do not expose location identifiers or raw mappings.
create or replace view koup_data.booking_clocks with (security_barrier) as
select m.client_id, count(*)::int as locations,
       case when count(m.timezone) = count(*) and count(distinct lower(btrim(m.timezone))) = 1
            then min(btrim(m.timezone)) end as timezone
from src.agency_integration_mapping m
where m.provider = 'ghl' and m.id = any ({{S_MAPPINGS}}) and m.client_id = any ({{S_BOOKINGS}})
group by m.client_id;

create or replace view koup_data.appointments with (security_barrier) as
select a.id, m.client_id, a.contact_id, cal.name as calendar_name, a.status::text as status, a.starts_at, a.provider_created_at as created_at,
       a.created_by_source, a.deleted, a.analytics_category, a.analytics_service, a.analytics_lead_source,
       case when a.analytics_parse_status = 'structured' then a.analytics_price_cents end as booking_value_cents
from src.agency_ghl_appointment a
join src.agency_integration_mapping m on m.id = a.integration_mapping_id
left join src.agency_ghl_calendar cal on cal.id = a.calendar_id and cal.integration_mapping_id = any ({{S_MAPPINGS}})
where a.integration_mapping_id = any ({{S_MAPPINGS}});

create or replace view koup_data.opportunities with (security_barrier) as
select o.id, m.client_id, o.contact_id, o.status, o.pipeline_id, o.pipeline_stage_id, o.monetary_value, o.currency, o.source, o.won_at,
       o.provider_updated_at as updated_at
from src.agency_ghl_opportunity o
join src.agency_integration_mapping m on m.id = o.integration_mapping_id
where o.integration_mapping_id = any ({{S_MAPPINGS}});

create or replace view koup_data.attribution with (security_barrier) as
select x.client_id, x.contact_id, x.appointment_id, x.source, x.match_level, x.campaign_id, x.ad_group_id as ad_set_id, x.ad_id, x.subject_at, x.attributed_at
from src.agency_analytics_attribution x
where x.client_id = any ({{S_ATTRIBUTION}});

-- Platform enforces one attribution per appointment. Collapse duplicates defensively
-- at each level, retaining a unique parent even if child IDs conflict or are absent.
create or replace view koup_data.meta_booking_matches with (security_barrier) as
select client_id,appointment_id,contact_id,min(campaign_id::text)::uuid as campaign_id,
       case when count(distinct ad_set_id)=1 then min(ad_set_id::text)::uuid end as ad_set_id,
       case when count(distinct ad_set_id)=1 and count(distinct ad_id)=1
            then min(ad_id::text) filter(where ad_set_id is not null)::uuid end as ad_id
from koup_data.attribution
where source='meta' and match_level='exact' and appointment_id is not null and campaign_id is not null
group by client_id,appointment_id,contact_id
having count(distinct campaign_id)=1;

create or replace view koup_data.daily_bookings with (security_barrier) as
select f.client_id, f.metric_date, f.daily_goal, f.booking_count
from src.agency_daily_report_day_fact f
where f.client_id = any ({{S_BOOKINGS}});
