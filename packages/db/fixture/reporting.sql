-- Update both fresh and previously seeded development fixtures.
alter table agency_ad_group add column if not exists destination_type text;
create table if not exists agency_square_connection (id uuid, environment text, status text);
create table if not exists agency_square_location (
  id text, client_id uuid, connection_id uuid, active integer, timezone text,
  assigned_at timestamptz, backfill_through timestamptz, last_synced_at timestamptz);
create table if not exists agency_square_payment (
  location_id text, created_at timestamptz, status text, currency text, amount bigint);
create table if not exists agency_square_refund (
  location_id text, created_at timestamptz, status text, currency text, amount bigint);
