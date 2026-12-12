-- Existing local FDW mappings are updated in place. Fresh installs create the
-- columns in 10_src.sql after the one-time migrations have run.
alter foreign table if exists src.agency_ghl_appointment
  add column if not exists analytics_parse_status text,
  add column if not exists analytics_price_cents bigint;
