-- Synthetic source for Koup Agents (docs/SPEC.md 4.6). Mirrors the 20 source tables of the protected copy,
-- including fake PII columns so masking can be tested. Column types follow koup-platform's Drizzle schema.
create type client_status as enum ('active','inactive');
create type agency_source_account_status as enum ('active','disconnected','ignored');
create type agency_integration_provider as enum ('ghl');
create type agency_appointment_status as enum ('new','confirmed','showed','cancelled','noshow','invalid');
create type agency_analytics_source as enum ('google','meta','website','unmatched','returning_customer');
create type agency_analytics_match_level as enum ('exact','tag','staff_note','none');

create table client (
  id uuid primary key, slug varchar(100) not null unique, name varchar(255) not null, normalized_key varchar(255) not null unique,
  status client_status not null default 'active',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create table agency_client_settings (
  client_id uuid primary key references client(id) on delete cascade,
  daily_booking_goal integer, budget numeric(12,2), hidden boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create table agency_setting (
  id integer primary key default 1, reporting_timezone varchar(100) not null default 'UTC',
  campaign_cpl_warning_threshold numeric(12,2) not null default 15.00,
  campaign_cpl_critical_threshold numeric(12,2) not null default 25.00);

create table agency_source_account (
  id uuid primary key, client_id uuid references client(id) on delete set null,
  data_provider varchar(50) not null, platform varchar(50) not null, connector varchar(50) not null,
  connector_account_id varchar(255) not null, external_account_id varchar(255) not null,
  external_account_name varchar(255) not null, normalized_name varchar(255) not null,
  status agency_source_account_status not null default 'active',
  last_synced_at timestamptz);
create index on agency_source_account (client_id);

create table agency_campaign (
  id uuid primary key, source_account_id uuid not null references agency_source_account(id) on delete cascade,
  external_id varchar(255) not null, name varchar(500) not null, objective varchar(255), campaign_type varchar(100),
  status varchar(100), daily_budget numeric(14,2),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on agency_campaign (source_account_id);

create table agency_ad_group (
  destination_type text,
  id uuid primary key, campaign_id uuid not null references agency_campaign(id) on delete cascade,
  external_id varchar(255) not null, name varchar(500) not null, status varchar(100), daily_budget numeric(14,2),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on agency_ad_group (campaign_id);

create table agency_ad (
  id uuid primary key, ad_group_id uuid not null references agency_ad_group(id) on delete cascade,
  external_id varchar(255) not null, name varchar(500) not null, status varchar(100),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on agency_ad (ad_group_id);

create table agency_ad_creative (
  ad_id uuid primary key references agency_ad(id) on delete cascade,
  source_account_id uuid not null references agency_source_account(id) on delete cascade,
  title text, body text, call_to_action_type varchar(100), link_url text,
  thumbnail_url text, raw_payload jsonb not null default '{}');

create table agency_lead (
  id uuid primary key, source_account_id uuid not null references agency_source_account(id) on delete cascade,
  external_id varchar(255) not null,
  campaign_id uuid, ad_group_id uuid, ad_id uuid, lead_form_id uuid,
  occurred_at timestamptz not null,
  full_name varchar(500), email varchar(500), phone_number varchar(100), raw_payload jsonb not null default '{}');
create index on agency_lead (source_account_id, occurred_at);

create table agency_ad_performance_daily (
  id uuid primary key, source_account_id uuid not null references agency_source_account(id) on delete cascade,
  campaign_id uuid not null, ad_group_id uuid not null, ad_id uuid not null,
  date date not null, currency varchar(10), spend numeric(14,2),
  impressions bigint, reach bigint, clicks bigint, link_clicks bigint, conversions bigint, leads bigint,
  messaging_conversations bigint, meta_lead_forms bigint, cpc numeric(14,2), ctr numeric(14,2),
  raw_payload jsonb not null default '{}');
create unique index on agency_ad_performance_daily (ad_id, date);
create index on agency_ad_performance_daily (source_account_id, date);

create table agency_integration_mapping (
  id uuid primary key, client_id uuid not null references client(id) on delete cascade,
  provider agency_integration_provider not null, external_location_id varchar(255) not null,
  timezone varchar(100) not null default 'UTC');
create unique index on agency_integration_mapping (client_id, provider);

create table agency_ghl_contact (
  id uuid primary key, integration_mapping_id uuid not null references agency_integration_mapping(id) on delete cascade,
  external_id varchar(255) not null,
  full_name varchar(500), email varchar(500), phone_number varchar(100),
  source text, first_touch_meta_campaign_id text, first_touch_meta_ad_id text,
  tags text[] not null default '{}',
  provider_created_at timestamptz, provider_updated_at timestamptz not null,
  raw_payload jsonb not null default '{}');
create unique index on agency_ghl_contact (integration_mapping_id, external_id);
create index on agency_ghl_contact (integration_mapping_id, provider_created_at);

create table agency_ghl_analytics_message (
  id uuid primary key, client_id uuid not null references client(id) on delete cascade,
  integration_mapping_id uuid not null, external_id varchar(255) not null,
  contact_external_id varchar(255) not null, conversation_external_id varchar(255),
  direction varchar(50), message_type varchar(100), source varchar(100), external_user_id varchar(255),
  date_added timestamptz not null, status varchar(100), body text);
create index on agency_ghl_analytics_message (client_id, date_added);
create index on agency_ghl_analytics_message (integration_mapping_id, date_added);

create table agency_ghl_calendar (
  id uuid primary key, integration_mapping_id uuid not null references agency_integration_mapping(id) on delete cascade,
  external_id varchar(255) not null, name varchar(500) not null);

create table agency_ghl_appointment (
  id uuid primary key, integration_mapping_id uuid not null, calendar_id uuid not null, contact_id uuid not null,
  external_id varchar(255) not null, status agency_appointment_status not null,
  title varchar(500), description text, notes text,
  created_by_source varchar(100),
  starts_at timestamptz not null, ends_at timestamptz not null,
  provider_created_at timestamptz not null, provider_updated_at timestamptz not null,
  deleted boolean not null default false,
  analytics_category text, analytics_service text, analytics_lead_source text,
    analytics_parse_status text, analytics_price_cents bigint);
create index on agency_ghl_appointment (integration_mapping_id, starts_at);
create index on agency_ghl_appointment (integration_mapping_id, provider_created_at);

create table agency_ghl_opportunity (
  id uuid primary key, integration_mapping_id uuid not null, contact_id uuid not null,
  external_id varchar(255) not null, status varchar(50) not null, name varchar(500),
  pipeline_id varchar(255), pipeline_stage_id varchar(255), monetary_value numeric(14,2), currency varchar(10),
  source text, won_at timestamptz not null, provider_updated_at timestamptz not null);
create index on agency_ghl_opportunity (integration_mapping_id, provider_updated_at);

create table agency_analytics_attribution (
  id uuid primary key, client_id uuid not null, integration_mapping_id uuid not null, contact_id uuid not null,
  appointment_id uuid, subject_at timestamptz not null, attributed_at timestamptz not null,
  source agency_analytics_source not null, match_level agency_analytics_match_level not null,
  campaign_id uuid, ad_group_id uuid, ad_id uuid);
create index on agency_analytics_attribution (client_id, subject_at);

create table agency_daily_report_day_fact (
  sync_target_id uuid not null, client_id uuid not null, metric_date date not null,
  daily_goal integer, booking_count integer not null,
  primary key (sync_target_id, metric_date));
create index on agency_daily_report_day_fact (client_id, metric_date);
