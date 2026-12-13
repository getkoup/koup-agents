-- Foreign tables over the protected copy (SPEC 4.4). Explicit columns only; never a personal column
-- (the single exception is the owner-only src_pii masking table). Existing mappings are preserved; use a versioned migration for column changes.
-- Columns marked (+) come from later koup-platform migrations; `bun run db:verify-source` confirms them.
do $$ begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'src' and t.typname = 'client_status') then
    create type src.client_status as enum ('active', 'inactive');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'src' and t.typname = 'agency_appointment_status') then
    create type src.agency_appointment_status as enum ('new', 'confirmed', 'showed', 'cancelled', 'noshow', 'invalid');
  end if;
end $$;


create foreign table if not exists src.client (id uuid, slug text, name text, status src.client_status)
  server koup_copy options (schema_name 'public', table_name 'client');
create foreign table if not exists src.agency_client_settings (client_id uuid, daily_booking_goal integer, budget numeric, hidden boolean)
  server koup_copy options (schema_name 'public', table_name 'agency_client_settings');
create foreign table if not exists src.agency_setting (reporting_timezone text, campaign_cpl_warning_threshold numeric, campaign_cpl_critical_threshold numeric, id integer)
  server koup_copy options (schema_name 'public', table_name 'agency_setting');
create foreign table if not exists src.agency_source_account (id uuid, client_id uuid, data_provider text, platform text, connector text,
    external_account_id text, external_account_name text, status text, last_synced_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agency_source_account');
create foreign table if not exists src.agency_campaign (id uuid, source_account_id uuid, external_id text, name text, objective text,
    campaign_type text, status text, daily_budget numeric)
  server koup_copy options (schema_name 'public', table_name 'agency_campaign');
create foreign table if not exists src.agency_ad_group (id uuid, campaign_id uuid, external_id text, name text, status text, daily_budget numeric, destination_type text)
  server koup_copy options (schema_name 'public', table_name 'agency_ad_group');
create foreign table if not exists src.agency_ad (id uuid, ad_group_id uuid, external_id text, name text, status text)
  server koup_copy options (schema_name 'public', table_name 'agency_ad');
create foreign table if not exists src.agency_ad_creative (ad_id uuid, source_account_id uuid, title text, body text, call_to_action_type text, link_url text)
  server koup_copy options (schema_name 'public', table_name 'agency_ad_creative');
create foreign table if not exists src.agency_lead (id uuid, source_account_id uuid, external_id text, campaign_id uuid, ad_group_id uuid, ad_id uuid,
    lead_form_id uuid, occurred_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agency_lead');
create foreign table if not exists src.agency_ad_performance_daily (id uuid, source_account_id uuid, campaign_id uuid, ad_group_id uuid, ad_id uuid,
    date date, currency text, spend numeric, impressions bigint, reach bigint, clicks bigint,
    link_clicks bigint,                -- (+)
    conversions bigint, leads bigint,
    messaging_conversations bigint,    -- (+)
    meta_lead_forms bigint,            -- (+)
    cpc numeric, ctr numeric)
  server koup_copy options (schema_name 'public', table_name 'agency_ad_performance_daily');
create foreign table if not exists src.agency_integration_mapping (id uuid, client_id uuid, provider text, external_location_id text, timezone text)
  server koup_copy options (schema_name 'public', table_name 'agency_integration_mapping');
create foreign table if not exists src.agency_ghl_contact (id uuid, integration_mapping_id uuid, external_id text, source text,
    first_touch_meta_campaign_id text,  -- (+)
    first_touch_meta_ad_id text,        -- (+)
    tags text[], provider_created_at timestamptz, provider_updated_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agency_ghl_contact');
create foreign table if not exists src.agency_ghl_analytics_message (id uuid, client_id uuid, integration_mapping_id uuid, contact_external_id text,
    conversation_external_id text, direction text, message_type text, source text, external_user_id text, date_added timestamptz,
    status text, body text)
  server koup_copy options (schema_name 'public', table_name 'agency_ghl_analytics_message');
create foreign table if not exists src.agency_ghl_appointment (id uuid, integration_mapping_id uuid, calendar_id uuid, contact_id uuid,
    status src.agency_appointment_status, starts_at timestamptz, provider_created_at timestamptz, created_by_source text,
    deleted boolean, analytics_category text, analytics_service text, analytics_lead_source text,
    analytics_parse_status text, analytics_price_cents bigint)
  server koup_copy options (schema_name 'public', table_name 'agency_ghl_appointment');
create foreign table if not exists src.agency_ghl_calendar (id uuid, integration_mapping_id uuid, name text)
  server koup_copy options (schema_name 'public', table_name 'agency_ghl_calendar');
create foreign table if not exists src.agency_ghl_opportunity (id uuid, integration_mapping_id uuid, contact_id uuid, status text, pipeline_id text,
    pipeline_stage_id text, monetary_value numeric, currency text, source text, won_at timestamptz, provider_updated_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agency_ghl_opportunity');
create foreign table if not exists src.agency_analytics_attribution (client_id uuid, contact_id uuid, appointment_id uuid, source text, match_level text,
    campaign_id uuid, ad_group_id uuid, ad_id uuid, subject_at timestamptz, attributed_at timestamptz)
  server koup_copy options (schema_name 'public', table_name 'agency_analytics_attribution');
create foreign table if not exists src.agency_daily_report_day_fact (client_id uuid, metric_date date, daily_goal integer, booking_count integer)
  server koup_copy options (schema_name 'public', table_name 'agency_daily_report_day_fact');

-- Owner-only. Used inside view definitions for name masking and contact city / state / country. Never granted.
create foreign table if not exists src_pii.agency_ghl_contact_masking (id uuid, external_id text, integration_mapping_id uuid, full_name text, raw_payload jsonb)
  server koup_copy options (schema_name 'public', table_name 'agency_ghl_contact');

-- Owner-only. Meta lead-form answers, read only inside koup_data.leads to derive a city answer and a yes/no answer to the
-- form's "do you live in or near <area>?" question. Answers that hold names, emails or phones are never selected. Never granted.
create foreign table if not exists src_pii.agency_lead_masking (id uuid, source_account_id uuid, form_answers jsonb)
  server koup_copy options (schema_name 'public', table_name 'agency_lead');
