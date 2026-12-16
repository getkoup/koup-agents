-- Worked queries for the Koup live database (koup-data-map skill).
-- Each query returns aggregates only.

-- 1. Find a client by name (active clients first).
select c.id, c.name, c.status
from client c
where c.name ilike '%' || :name || '%'
   or exists (select 1 from client_alias x where x.client_id = c.id and x.original_label ilike '%' || :name || '%')
order by (c.status = 'active') desc, c.name
limit 5;

-- 2. Bookings and revenue for one client, the Advanced analytics way (all statuses, created day in the reporting timezone).
select count(*) as bookings,
       coalesce(sum(b.analytics_price_cents) filter (where b.analytics_parse_status = 'structured'), 0) / 100.0 as revenue_usd,
       count(*) filter (where b.status = 'cancelled') as of_which_cancelled
from agency_ghl_appointment b
join agency_integration_mapping m on m.id = b.integration_mapping_id
where m.client_id = :client_id::uuid
  and not b.deleted
  and timezone(coalesce((select s.reporting_timezone from agency_setting s where s.id = 1), 'UTC'), b.provider_created_at)::date
      between :from::date and :to::date;

-- 3. Bookings by status (to explain a difference with a filtered view).
select b.status, count(*)
from agency_ghl_appointment b
join agency_integration_mapping m on m.id = b.integration_mapping_id
where m.client_id = :client_id::uuid and not b.deleted
  and timezone(coalesce((select s.reporting_timezone from agency_setting s where s.id = 1), 'UTC'), b.provider_created_at)::date
      between :from::date and :to::date
group by b.status order by 2 desc;

-- 4. Spend by platform.
select a.platform, round(sum(p.spend), 2) as spend_usd
from agency_ad_performance_daily p
join agency_source_account a on a.id = p.source_account_id
where a.client_id = :client_id::uuid and a.platform = 'facebook' and p.date between :from::date and :to::date
group by a.platform
union all
select a.platform, round(sum(p.spend), 2)
from agency_google_performance_daily p
join agency_source_account a on a.id = p.source_account_id
where a.client_id = :client_id::uuid and a.platform = 'google' and p.date between :from::date and :to::date
group by a.platform;

-- 5. Meta-reported leads (forms from non-DM campaigns, conversations from DM campaigns).
select coalesce(sum(case when coalesce(c.name, '') ~* '(^|[^a-z])dm([^a-z]|$)' then 0 else coalesce(p.meta_lead_forms, 0) end), 0) as forms,
       coalesce(sum(case when coalesce(c.name, '') ~* '(^|[^a-z])dm([^a-z]|$)' then coalesce(p.messaging_conversations, 0) else 0 end), 0) as messages
from agency_ad_performance_daily p
join agency_source_account a on a.id = p.source_account_id and a.platform = 'facebook'
left join agency_campaign c on c.id = p.campaign_id
where a.client_id = :client_id::uuid and p.date between :from::date and :to::date;

-- 6. Google-reported leads (round each type, then add).
with accounts as (
  select a.id, exists (select 1 from agency_google_conversion_action_daily x
                       where x.source_account_id = a.id and x.category in ('REQUEST_QUOTE', 'SUBMIT_LEAD_FORM')) as has_forms
  from agency_source_account a where a.client_id = :client_id::uuid and a.platform = 'google'
), r as (
  select coalesce(sum(d.conversions) filter (where d.category = 'PHONE_CALL_LEAD'), 0) as calls,
         coalesce(sum(d.conversions) filter (where d.category in ('REQUEST_QUOTE', 'SUBMIT_LEAD_FORM')
                                              or (not a.has_forms and d.category = 'PAGE_VIEW')), 0) as forms,
         coalesce(sum(d.conversions) filter (where d.action_name = 'local_services_message_lead'), 0) as messages
  from accounts a
  left join agency_google_conversion_action_daily d on d.source_account_id = a.id and d.date between :from::date and :to::date
)
select round(calls) as calls, round(forms) as forms, round(messages) as messages,
       round(calls) + round(forms) + round(messages) as google_leads
from r;

-- 7. GHL contacts created in the period by attributed source (UTC days).
select coalesce(a.source::text, 'no attribution') as source, count(*) as contacts
from agency_ghl_contact c
join agency_integration_mapping m on m.id = c.integration_mapping_id
left join agency_analytics_attribution a on a.contact_id = c.id and a.appointment_id is null and a.client_id = m.client_id
where m.client_id = :client_id::uuid
  and c.provider_created_at >= (:from::date::timestamp at time zone 'UTC')
  and c.provider_created_at < ((:to::date + 1)::timestamp at time zone 'UTC')
group by 1 order by 2 desc;

-- 8. Bookings by attributed source and campaign (exact matches only for campaigns).
select a.source::text as source,
       case when a.match_level = 'exact' then coalesce(cp.name, '(no campaign)') else '(not matched to a campaign)' end as campaign,
       count(*) as bookings,
       coalesce(sum(b.analytics_price_cents) filter (where b.analytics_parse_status = 'structured'), 0) / 100.0 as revenue_usd
from agency_ghl_appointment b
join agency_integration_mapping m on m.id = b.integration_mapping_id
left join agency_analytics_attribution a on a.appointment_id = b.id
left join agency_campaign cp on cp.id = a.campaign_id
where m.client_id = :client_id::uuid and not b.deleted
  and timezone(coalesce((select s.reporting_timezone from agency_setting s where s.id = 1), 'UTC'), b.provider_created_at)::date
      between :from::date and :to::date
group by 1, 2 order by 3 desc;

-- 9. Spend, bookings, revenue, ROAS and cost per booking by day for a client.
with days as (select d::date as day from generate_series(:from::date, :to::date, interval '1 day') d),
spend as (
  select p.date as day, sum(p.spend) as usd from agency_ad_performance_daily p join agency_source_account a on a.id = p.source_account_id
  where a.client_id = :client_id::uuid and a.platform = 'facebook' and p.date between :from::date and :to::date group by 1
  union all
  select p.date, sum(p.spend) from agency_google_performance_daily p join agency_source_account a on a.id = p.source_account_id
  where a.client_id = :client_id::uuid and a.platform = 'google' and p.date between :from::date and :to::date group by 1
), bookings as (
  select timezone(coalesce((select s.reporting_timezone from agency_setting s where s.id = 1), 'UTC'), b.provider_created_at)::date as day,
         count(*) as n, coalesce(sum(b.analytics_price_cents) filter (where b.analytics_parse_status = 'structured'), 0) / 100.0 as revenue
  from agency_ghl_appointment b join agency_integration_mapping m on m.id = b.integration_mapping_id
  where m.client_id = :client_id::uuid and not b.deleted group by 1
)
select d.day, round(coalesce(sum(s.usd), 0), 2) as spend_usd, coalesce(max(b.n), 0) as bookings, coalesce(max(b.revenue), 0) as revenue_usd,
       round(coalesce(max(b.revenue), 0) / nullif(sum(s.usd), 0), 2) as roas,
       round(sum(s.usd) / nullif(max(b.n), 0), 2) as cost_per_booking
from days d left join spend s on s.day = d.day left join bookings b on b.day = d.day
group by d.day order by d.day;

-- 10. Every active client: bookings and spend in the period (agency overview).
select c.name,
       (select count(*) from agency_ghl_appointment b join agency_integration_mapping m on m.id = b.integration_mapping_id
        where m.client_id = c.id and not b.deleted
          and timezone(coalesce((select s.reporting_timezone from agency_setting s where s.id = 1), 'UTC'), b.provider_created_at)::date
              between :from::date and :to::date) as bookings,
       round(coalesce((select sum(p.spend) from agency_ad_performance_daily p join agency_source_account a on a.id = p.source_account_id
                       where a.client_id = c.id and a.platform = 'facebook' and p.date between :from::date and :to::date), 0)
           + coalesce((select sum(p.spend) from agency_google_performance_daily p join agency_source_account a on a.id = p.source_account_id
                       where a.client_id = c.id and a.platform = 'google' and p.date between :from::date and :to::date), 0), 2) as spend_usd
from client c
where c.status = 'active'
order by bookings desc, c.name;
