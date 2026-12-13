-- Existing FDW mappings. Fresh installs use repeatable/10_src.sql.
alter foreign table if exists src.agency_setting add column if not exists id integer;
alter foreign table if exists src.agency_ad_group add column if not exists destination_type text;
