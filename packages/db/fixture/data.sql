-- Deterministic synthetic data: 60 clients, 90 days ending yesterday. All people and numbers are fake.
select setseed(0.4242);

create temp table _p as select (current_date - 1)::date as last_day;

-- Clients and per-client behaviour knobs -------------------------------------------------------
create temp table _c as
with pre(i, v) as (select n, (array['Bright','Peak','Summit','Harbor','Oak','Maple','Urban','Prime','Velvet','Coastal','Nova','Iron'])[(n-1)%12+1] from generate_series(1,60) n),
     suf(i, v) as (select n, (array['Dental','Auto Detailing','Fitness Studio','Med Spa','Physio','Roofing','Law Office','Hair Studio','Vision Care','Pet Clinic'])[(n-1)%10+1] from generate_series(1,60) n)
select pre.i as i,
       md5('koup-fixture-client-' || pre.i)::uuid as id,
       pre.v || ' ' || suf.v as name,
       lower(replace(pre.v || '-' || suf.v, ' ', '-')) as slug,
       case when pre.i % 3 = 0 then 'USD' else 'INR' end as cur,
       case when pre.i % 3 = 0 then 15 + (pre.i * 7) % 15 else 300 + (pre.i * 37) % 250 end as cpl_base,
       case when pre.i % 3 = 0 then 8 + (pre.i * 3) % 7 else 250 + (pre.i * 53) % 250 end as adset_budget,
       case when pre.i % 4 = 1 then 0.27 else 0.08 end as out_p,
       (pre.i % 5 = 0) as slow,
       case when pre.i % 7 = 0 then 0.35 else 0.75 end as show_rate,
       (pre.i % 4 = 0) as jump,
       2 + pre.i % 5 as goal
from pre join suf using (i);

insert into client (id, slug, name, normalized_key, status)
select id, slug, name, lower(name), case when i in (7, 33, 51) then 'inactive'::client_status else 'active'::client_status end from _c;

insert into agency_client_settings (client_id, daily_booking_goal, budget, hidden)
select id, goal, round(adset_budget * 9 * 30, 2), (i in (12, 40)) from _c where i not in (58, 59, 60);

insert into agency_setting (id, reporting_timezone) values (1, 'Asia/Kolkata');

-- Geography ----------------------------------------------------------------------------------------
create temp table _city(cur text, idx int, city text, state text, country text);
insert into _city
select 'USD', ord - 1, c.city, c.state, 'US'
from unnest(array['Austin','Dallas','Houston','Denver','Phoenix','Seattle','Portland','Boston','Atlanta','Miami','Chicago','Detroit'],
            array['TX','TX','TX','CO','AZ','WA','OR','MA','GA','FL','IL','MI']) with ordinality as c(city, state, ord);
insert into _city
select 'INR', ord - 1, c.city, c.state, 'IN'
from unnest(array['Mumbai','Pune','Delhi','Bangalore','Chennai','Hyderabad','Kolkata','Ahmedabad','Jaipur','Surat','Nagpur','Indore'],
            array['MH','MH','DL','KA','TN','TS','WB','GJ','RJ','GJ','MH','MP']) with ordinality as c(city, state, ord);

-- Source accounts, campaigns, ad sets, ads ---------------------------------------------------------------
insert into agency_source_account (id, client_id, data_provider, platform, connector, connector_account_id, external_account_id,
                                   external_account_name, normalized_name, status, last_synced_at)
select md5('sa-meta-' || i)::uuid, id, 'windsor', 'meta', 'facebook', 'ca_' || (2000000 + i * 17), 'act_' || (1000000 + i * 17),
       name || ' (Meta)', lower(name), 'active', now() - interval '3 hours' from _c;
insert into agency_source_account (id, client_id, data_provider, platform, connector, connector_account_id, external_account_id,
                                   external_account_name, normalized_name, status, last_synced_at)
select md5('sa-google-' || i)::uuid, id, 'windsor', 'google', 'google_ads', 'cg_' || (3000000 + i * 17), 'ga_' || (5000000 + i * 17),
       name || ' (Google)', lower(name) || ' g', 'active', now() - interval '5 hours' from _c where i % 3 = 0;

create temp table _ad as
select c.i, c.id as client_id, c.cur, c.cpl_base, c.adset_budget, c.jump,
       md5('sa-meta-' || c.i)::uuid as sa_id,
       cp, st, ad,
       md5('camp-' || c.i || '-' || cp)::uuid as camp_id,
       md5('adset-' || c.i || '-' || cp || '-' || st)::uuid as adset_id,
       md5('ad-' || c.i || '-' || cp || '-' || st || '-' || ad)::uuid as ad_id,
       (c.i * 1000000 + cp * 10000 + st * 100 + ad)::text as ad_ext,
       case when random() < 0.15 then 0.2 + random() * 0.2 else 0.8 + random() * 1.0 end as q
from _c c, generate_series(1, 3) cp, generate_series(1, 3) st, generate_series(1, 3) ad;

insert into agency_campaign (id, source_account_id, external_id, name, objective, campaign_type, status, daily_budget)
select distinct camp_id, sa_id, (i * 1000 + cp)::text,
       (select name from _c where _c.i = a.i) || ' | ' || (array['Leads - Offer','Leads - Evergreen','Messages - DM'])[cp],
       case when cp = 3 then 'OUTCOME_ENGAGEMENT' else 'OUTCOME_LEADS' end, 'META', 'ACTIVE', adset_budget * 3
from _ad a;

insert into agency_ad_group (id, campaign_id, external_id, name, status, daily_budget)
select distinct adset_id, camp_id, (i * 10000 + cp * 100 + st)::text, 'Set ' || cp || '.' || st || ' ' || (array['Broad','Lookalike','Interest'])[st], 'ACTIVE', adset_budget
from _ad;

insert into agency_ad (id, ad_group_id, external_id, name, status)
select ad_id, adset_id, ad_ext, 'Ad ' || cp || '.' || st || '.' || ad || ' ' || (array['Spring Offer','Free Consult','Testimonial'])[ad], 'ACTIVE' from _ad;

insert into agency_ad_creative (ad_id, source_account_id, title, body, call_to_action_type, link_url)
select ad_id, sa_id, (array['Spring Offer','Free Consult','Real Results'])[ad],
       'Book your visit this week. Limited slots, local team, no obligation.', (array['LEARN_MORE','BOOK_NOW','SEND_MESSAGE'])[ad],
       'https://example.com/offer/' || i from _ad;

-- Daily performance --------------------------------------------------------------------------------------
create temp table _perf as
select md5(a.ad_id::text || d::text)::uuid as id, a.sa_id, a.camp_id, a.adset_id, a.ad_id, d::date as date, a.cur, a.i, a.ad_ext,
       (a.adset_budget / 3.0 * (0.75 + 0.5 * random()) * case when a.q < 0.4 then 1.8 else 1.0 end)::numeric as spend,
       a.cpl_base / (a.q * case when a.jump and d::date > (select last_day from _p) - 10 then 0.45 else 1.0 end * (0.85 + 0.3 * random())) as eff_cpl,
       random() as r1, random() as r2
from _ad a, generate_series((select last_day - 89 from _p)::timestamp, (select last_day from _p)::timestamp, interval '1 day') d;

create temp table _perf2 as
select p.*, round(p.spend, 2) as spend2, floor(p.spend / p.eff_cpl + p.r1)::int as leads_n from _perf p;

insert into agency_ad_performance_daily (id, source_account_id, campaign_id, ad_group_id, ad_id, date, currency, spend, impressions, reach,
       clicks, link_clicks, conversions, leads, messaging_conversations, meta_lead_forms, cpc, ctr)
select id, sa_id, camp_id, adset_id, ad_id, date, cur, spend2,
       imp, round(imp * 0.72), clk, round(clk * 0.8), leads_n, leads_n, leads_n - mlf, mlf,
       round(spend2 / nullif(clk, 0), 2), round(clk::numeric / nullif(imp, 0) * 100, 2)
from (select p.*, round(p.spend2 / (case when p.cur = 'INR' then 180 else 9 end * (0.8 + 0.4 * p.r2)) * 1000)::bigint as imp,
             round(p.leads_n * 0.7)::int as mlf from _perf2 p) x,
     lateral (select round(x.imp * (0.012 + 0.012 * x.r2))::bigint as clk) y;

-- Meta lead rows (fake PII) --------------------------------------------------------------------------
create temp table _first(ix int, v text);
insert into _first select ord, v from unnest(array['Maria','John','Aisha','Liam','Priya','Noah','Sofia','Arjun','Emma','Raj','Olivia','Mateo','Ananya','Lucas','Mia','Vikram','Zoe','Kabir','Ella','Daniel']) with ordinality t(v, ord);
create temp table _last(ix int, v text);
insert into _last select ord, v from unnest(array['Smith','Patel','Garcia','Khan','Johnson','Sharma','Lopez','Brown','Nair','Davis','Singh','Miller','Reddy','Wilson','Gupta','Moore','Iyer','Taylor','Mehta','Clark']) with ordinality t(v, ord);

insert into agency_lead (id, source_account_id, external_id, campaign_id, ad_group_id, ad_id, occurred_at, full_name, email, phone_number, raw_payload)
select md5(p.id::text || n)::uuid, p.source_account_id, 'lead_' || substr(md5(p.id::text || n), 1, 12), p.campaign_id, p.ad_group_id, p.ad_id,
       p.date::timestamptz + interval '6 hours' + random() * interval '14 hours',
       f.v || ' ' || l.v, lower(f.v || '.' || l.v) || n || '@example.test', '+1555' || lpad(((abs(hashtext(p.id::text || n)) % 9000000) + 1000000)::text, 7, '0'),
       jsonb_build_object('form', 'lead_form_1')
from agency_ad_performance_daily p
cross join lateral generate_series(1, p.meta_lead_forms::int) n
join _first f on f.ix = (abs(hashtext(p.id::text || n)) % 20) + 1
join _last l on l.ix = (abs(hashtext(n || p.id::text)) % 20) + 1
where p.meta_lead_forms > 0;

-- GHL side ------------------------------------------------------------------------------------------
insert into agency_integration_mapping (id, client_id, provider, external_location_id, timezone)
select md5('map-' || i)::uuid, id, 'ghl', 'loc_' || substr(md5('loc' || i), 1, 14), case when cur = 'INR' then 'Asia/Kolkata' else 'America/Chicago' end from _c;

insert into agency_ghl_calendar (id, integration_mapping_id, external_id, name)
select md5('cal-' || i || '-' || k)::uuid, md5('map-' || i)::uuid, 'cal_' || substr(md5('cal' || i || k), 1, 10), (array['Consultation','Treatment'])[k]
from _c, generate_series(1, 2) k;

-- Contacts: one per Meta lead (linked to the ad), plus some website / referral contacts.
create temp table _contact as
select md5('contact-' || p.id::text || n)::uuid as id, c.i, c.id as client_id, md5('map-' || c.i)::uuid as map_id, c.cur, c.out_p, c.slow, c.show_rate,
       'ct_' || substr(md5('contact-' || p.id::text || n), 1, 16) as ext,
       p.date::timestamptz + interval '6 hours' + random() * interval '14 hours' as created_at,
       p.ad_ext as ad_ext, 'Meta Ads' as source,
       (abs(hashtext(p.id::text || n)) % 20) + 1 as fn, (abs(hashtext(n || p.id::text)) % 20) + 1 as ln,
       random() as r_city, random() as r_pii, random() as r_appt, random() as r_resp, random() as r_extra
from _perf2 p join _c c on c.i = p.i, lateral generate_series(1, p.leads_n) n
where p.leads_n > 0;

insert into _contact
select md5('contact-web-' || c.i || '-' || d)::uuid, c.i, c.id, md5('map-' || c.i)::uuid, c.cur, c.out_p, c.slow, c.show_rate,
       'ct_' || substr(md5('contact-web-' || c.i || '-' || d), 1, 16),
       d::timestamptz + interval '8 hours' + random() * interval '10 hours', null,
       case when random() < 0.6 then 'Website' else 'Referral' end,
       (abs(hashtext(c.i || '-' || d)) % 20) + 1, (abs(hashtext(d || '-' || c.i)) % 20) + 1,
       random(), random(), random(), random(), random()
from _c c, generate_series((select last_day - 89 from _p)::timestamp, (select last_day from _p)::timestamp, interval '1 day') d
where random() < 0.3;

create temp table _contact2 as
select k.*, f.v as first_name, l.v as last_name,
       case when k.r_city < k.out_p then (select city from _city cc where cc.cur = k.cur and cc.idx = (k.i + 3 + (abs(hashtext(k.ext)) % 8)) % 12)
            when k.r_city < k.out_p + (1 - k.out_p) * 0.5 then (select city from _city cc where cc.cur = k.cur and cc.idx = k.i % 12)
            when k.r_city < k.out_p + (1 - k.out_p) * 0.8 then (select city from _city cc where cc.cur = k.cur and cc.idx = (k.i + 1) % 12)
            else (select city from _city cc where cc.cur = k.cur and cc.idx = (k.i + 2) % 12) end as city
from _contact k join _first f on f.ix = k.fn join _last l on l.ix = k.ln;

insert into agency_ghl_contact (id, integration_mapping_id, external_id, full_name, email, phone_number, source,
       first_touch_meta_campaign_id, first_touch_meta_ad_id, tags, provider_created_at, provider_updated_at, raw_payload)
select k.id, k.map_id, k.ext, k.first_name || ' ' || k.last_name,
       lower(k.first_name || '.' || k.last_name) || (abs(hashtext(k.ext)) % 900) || '@example.test',
       '+1555' || lpad(((abs(hashtext(k.ext)) % 9000000) + 1000000)::text, 7, '0'),
       k.source,
       case when k.ad_ext is null then null else (select ac.external_id from agency_ad a join agency_ad_group g on g.id = a.ad_group_id join agency_campaign ac on ac.id = g.campaign_id where a.external_id = k.ad_ext) end,
       k.ad_ext,
       case when k.source = 'Meta Ads' then array['meta','lead'] else array[lower(k.source)] end,
       k.created_at, k.created_at,
       jsonb_build_object('city', k.city, 'state', (select state from _city cc where cc.city = k.city limit 1),
                          'country', (select country from _city cc where cc.city = k.city limit 1), 'note', 'fixture')
from _contact2 k;

-- Messages -------------------------------------------------------------------------------------------
create temp table _resp as
select k.id, k.ext, k.map_id, k.client_id, k.created_at, k.first_name, k.last_name, k.i, k.r_pii, k.r_extra,
       (select email from agency_ghl_contact g where g.id = k.id) as email,
       (select phone_number from agency_ghl_contact g where g.id = k.id) as phone,
       case
         when k.slow then case when k.r_resp < 0.15 then k.r_resp * 30 / 0.15 * 0.15
                               when k.r_resp < 0.40 then 60 + (k.r_resp - 0.15) * 400
                               when k.r_resp < 0.75 then 180 + (k.r_resp - 0.40) * 3500
                               else null end
         else case when k.r_resp < 0.85 then k.r_resp / 0.85 * 4.5
                   when k.r_resp < 0.95 then 6 + (k.r_resp - 0.85) * 450
                   when k.r_resp < 0.98 then 100 + (k.r_resp - 0.95) * 4000
                   else null end
       end as delay_min
from _contact2 k;

insert into agency_ghl_analytics_message (id, client_id, integration_mapping_id, external_id, contact_external_id, conversation_external_id,
       direction, message_type, source, external_user_id, date_added, status, body)
select md5('msg-in-' || id)::uuid, client_id, map_id, 'm_' || substr(md5('in' || id), 1, 16), ext, 'conv_' || ext,
       'inbound', 'TYPE_SMS', 'form', null, created_at + interval '20 seconds', 'delivered',
       case when r_pii < 0.5 then 'Hi, I am ' || first_name || ' ' || last_name || '. Interested in the offer, call me on ' || phone || ' or email ' || email || '.'
            when r_pii < 0.8 then 'Hello, what is the price for the first visit? Check https://example.test/p/' || i
            else 'Hi, do you have availability this week?' end
from _resp;

insert into agency_ghl_analytics_message (id, client_id, integration_mapping_id, external_id, contact_external_id, conversation_external_id,
       direction, message_type, source, external_user_id, date_added, status, body)
select md5('msg-out-' || id)::uuid, client_id, map_id, 'm_' || substr(md5('out' || id), 1, 16), ext, 'conv_' || ext,
       'outbound', 'TYPE_SMS', 'app', 'staff_' || (i % 3), least(created_at + make_interval(secs => delay_min * 60), now() - interval '1 minute'), 'delivered',
       'Hi ' || first_name || ', thanks for reaching out! We have openings this week. Want me to book you in?'
from _resp where delay_min is not null;

insert into agency_ghl_analytics_message (id, client_id, integration_mapping_id, external_id, contact_external_id, conversation_external_id,
       direction, message_type, source, external_user_id, date_added, status, body)
select md5('msg-in2-' || id)::uuid, client_id, map_id, 'm_' || substr(md5('in2' || id), 1, 16), ext, 'conv_' || ext,
       'inbound', 'TYPE_SMS', 'app', null, least(created_at + make_interval(secs => (coalesce(delay_min, 30) + 15) * 60), now() - interval '1 minute'), 'delivered',
       'Yes please, Thursday afternoon works. My number is ' || phone || '.'
from _resp where delay_min is not null and r_extra < 0.45;

-- Appointments, opportunities, attribution ---------------------------------------------------------------
create temp table _appt as
select md5('appt-' || k.id)::uuid as id, k.id as contact_id, k.map_id, k.client_id, k.i, k.cur, k.ext, k.source, k.ad_ext, k.show_rate, k.city, k.first_name, k.last_name,
       least(k.created_at + interval '2 hours' + random() * interval '3 days', now() - interval '5 minutes') as created_at,
       1 + floor(random() * 6)::int as start_days, random() as r_status, random() as r_opp, random() as r_val, random() as r_cal
from _contact2 k
where k.r_appt < case when k.source = 'Meta Ads' then 0.2 else 0.12 end * case when k.city in (select city from _city where idx not in (k.i % 12, (k.i + 1) % 12, (k.i + 2) % 12) and cur = k.cur) then 0.3 else 1 end;

create temp table _appt2 as
select a.*, a.created_at + (a.start_days || ' days')::interval as starts_at,
       case when a.created_at + (a.start_days || ' days')::interval > now() then (case when a.r_status < 0.5 then 'new' else 'confirmed' end)
            when a.r_status < a.show_rate * 0.9 then 'showed'
            when a.r_status < 0.93 then 'noshow'
            when a.r_status < 0.98 then 'cancelled'
            else 'invalid' end as status
from _appt a;

insert into agency_ghl_appointment (id, integration_mapping_id, calendar_id, contact_id, external_id, status, title, description, notes,
       created_by_source, starts_at, ends_at, provider_created_at, provider_updated_at, deleted, analytics_category, analytics_service, analytics_lead_source)
select a.id, a.map_id, md5('cal-' || a.i || '-' || (1 + (a.r_cal > 0.7)::int))::uuid, a.contact_id, 'ap_' || substr(md5(a.id::text), 1, 14), a.status::agency_appointment_status,
       'Consult - ' || a.first_name || ' ' || a.last_name, 'Caller ' || a.first_name || ' asked about pricing', 'Prefers afternoons. Contact ' || a.first_name,
       (array['calendar_widget','workflow','staff'])[1 + floor(a.r_cal * 2.99)::int], a.starts_at, a.starts_at + interval '45 minutes', a.created_at, a.created_at, (a.r_val > 0.99),
       (array['Consultation','Treatment'])[1 + (a.r_cal > 0.7)::int], (array['Initial visit','Follow-up','Deep clean'])[1 + floor(a.r_val * 2.99)::int], case when a.source = 'Meta Ads' then 'Meta' else a.source end
from _appt2 a;

insert into agency_ghl_opportunity (id, integration_mapping_id, contact_id, external_id, status, name, pipeline_id, pipeline_stage_id,
       monetary_value, currency, source, won_at, provider_updated_at)
select md5('opp-' || a.id)::uuid, a.map_id, a.contact_id, 'op_' || substr(md5(a.id::text), 1, 14),
       case when a.status = 'showed' and a.r_opp < 0.6 then 'won' when a.status in ('noshow', 'cancelled') and a.r_opp < 0.4 then 'lost' else 'open' end,
       'Opportunity - ' || a.first_name || ' ' || a.last_name, 'pipe_main',
       (array['stage_new','stage_hot','stage_followup','stage_proposal'])[1 + floor(a.r_opp * 3.99)::int],
       round((case when a.cur = 'INR' then 8000 else 180 end * (0.5 + a.r_val * 2))::numeric, 2), a.cur, a.source,
       least(a.starts_at + (floor(a.r_opp * 4) || ' days')::interval, now() - interval '1 hour'),
       least(a.starts_at + (floor(a.r_opp * 4) || ' days')::interval, now() - interval '1 hour')
from _appt2 a where a.status <> 'invalid';

insert into agency_analytics_attribution (id, client_id, integration_mapping_id, contact_id, appointment_id, subject_at, attributed_at, source, match_level,
       campaign_id, ad_group_id, ad_id)
select md5('attr-' || a.id)::uuid, a.client_id, a.map_id, a.contact_id, a.id, a.created_at, a.created_at + interval '2 minutes',
       case a.source when 'Meta Ads' then 'meta' when 'Website' then 'website' else 'unmatched' end::agency_analytics_source,
       case a.source when 'Meta Ads' then 'exact' when 'Website' then 'tag' else 'none' end::agency_analytics_match_level,
       ad.campaign_id, ad.ad_group_id, ad.ad_id
from _appt2 a
left join lateral (select g.campaign_id, g.id as ad_group_id, d.id as ad_id from agency_ad d join agency_ad_group g on g.id = d.ad_group_id where d.external_id = a.ad_ext) ad on true
where a.status <> 'invalid';

insert into agency_analytics_attribution (id, client_id, integration_mapping_id, contact_id, appointment_id, subject_at, attributed_at, source, match_level,
       campaign_id, ad_group_id, ad_id)
select md5('attr-lead-' || k.id)::uuid, k.client_id, k.map_id, k.id, null, k.created_at, k.created_at + interval '1 minute',
       case k.source when 'Meta Ads' then 'meta' when 'Website' then 'website' else 'unmatched' end::agency_analytics_source,
       case k.source when 'Meta Ads' then 'exact' when 'Website' then 'tag' else 'none' end::agency_analytics_match_level,
       ad.campaign_id, ad.ad_group_id, ad.ad_id
from _contact2 k
left join lateral (select g.campaign_id, g.id as ad_group_id, d.id as ad_id from agency_ad d join agency_ad_group g on g.id = d.ad_group_id where d.external_id = k.ad_ext) ad on true
where k.id not in (select contact_id from _appt2);

insert into agency_daily_report_day_fact (sync_target_id, client_id, metric_date, daily_goal, booking_count)
select md5('sync-' || c.i)::uuid, c.id, d::date, c.goal,
       (select count(*) from agency_ghl_appointment a where a.integration_mapping_id = md5('map-' || c.i)::uuid and not a.deleted and a.provider_created_at::date = d::date)
from _c c, generate_series((select last_day - 89 from _p)::timestamp, (select last_day from _p)::timestamp, interval '1 day') d;

analyze;
