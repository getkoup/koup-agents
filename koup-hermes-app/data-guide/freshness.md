
# Data freshness

Koup Platform shows four freshness lines per client: **Google**, **Meta**, **GHL** and **Matching**. Run the
query below and say when a figure may be incomplete.

```sql
-- :client_id is the client uuid.
with accounts as (
  select platform, count(*) as accounts,
         case when bool_and(last_synced_at is not null) then min(last_synced_at) end as succeeded
  from agency_source_account where client_id = :client_id::uuid and platform in ('google', 'facebook') group by platform
), states as (
  select provider, last_succeeded_at, last_failed_at, last_error_message is not null as has_error
  from agency_client_synchronization_state where client_id = :client_id::uuid
), ghl as (
  select last_successful_sync_at from agency_integration_mapping where client_id = :client_id::uuid and provider = 'ghl'
), matching as (
  select incremental_through_at, coalesce(lease_expires_at > now(), false) as running
  from agency_analytics_matching_state where client_id = :client_id::uuid
), active as (
  select t.provider, case when bool_or(t.status = 'running') then 'running' else 'pending' end as status
  from agency_all_client_sync_target t join agency_all_client_sync_run r on r.id = t.run_id and r.purpose = 'operational'
  where t.client_id = :client_id::uuid and t.status in ('pending', 'running') group by t.provider
)
select 'Google' as provider, (select accounts from accounts where platform = 'google') as accounts,
       (select succeeded from accounts where platform = 'google') as last_succeeded,
       (select last_failed_at from states where provider = 'windsor') as last_failed,
       (select status from active where provider = 'windsor') as active
union all
select 'Meta', (select accounts from accounts where platform = 'facebook'), (select succeeded from accounts where platform = 'facebook'),
       (select last_failed_at from states where provider = 'windsor'), (select status from active where provider = 'windsor')
union all
select 'GHL', (select count(*) from ghl), coalesce((select last_succeeded_at from states where provider = 'ghl'), (select last_successful_sync_at from ghl)),
       (select last_failed_at from states where provider = 'ghl'), (select status from active where provider = 'ghl')
union all
select 'Matching', (select count(*) from matching), (select incremental_through_at from matching), null,
       (select case when running then 'running' end from matching);
```

## Reading it

Per line, the status is (the same order as Koup Platform):

1. **unassigned**: no account of that kind (accounts 0 or null). For Matching: **no data**.
2. **running** or **pending**: a sync for the client is running or queued now (`active`).
3. **failed**: `last_failed` is later than `last_succeeded` (or nothing ever succeeded).
4. **succeeded** at `last_succeeded`; **no data** when it never succeeded.

- Google and Meta freshness is the *oldest* `last_synced_at` of the client's ad accounts of that platform: one
  stale account makes the platform stale.
- Matching (`incremental_through_at`) is how far bookings and contacts have been attributed to a source. Source
  splits after that time are incomplete.
- When the period ends today or yesterday and a line is not "succeeded" within the last few hours, say so with
  the time it last succeeded (in the user's timezone), e.g. "Meta last synced 06:10; today's spend may be partial."
  Only the time of the sync is told on the user's clock; figures stay on the agency reporting timezone.
- Never quote `last_error_message` text to the user; say the sync failed and when.

## Where the data ends

A sync can run every hour and bring nothing new, so the sync time alone does not show that a period is complete.
Read the last day each source really has, and put it in the first line when it falls before the end of the period.

```sql
select a.platform, a.id, max(p.date) as last_row, max(p.date) filter (where p.spend > 0) as last_spend,
       (select count(*) filter (where g.status = 'ACTIVE') from agency_ad_group g join agency_campaign c on c.id = g.campaign_id
        where c.source_account_id = a.id) as active_ad_sets,
       (select max(g.status_checked_at)::date from agency_ad_group g join agency_campaign c on c.id = g.campaign_id
        where c.source_account_id = a.id) as status_checked
from agency_source_account a
join (select source_account_id, date, spend from agency_ad_performance_daily
      union all select source_account_id, date, spend from agency_google_performance_daily) p on p.source_account_id = a.id
where a.client_id = :client_id::uuid group by a.platform, a.id;
```

- **Meta, spend ended and no ad set is `ACTIVE`:** the ads were switched off. Say "last spend 3 Dec, no active ad
  sets"; the zero afterwards is real.
- **Meta, spend ended but an ad set is still `ACTIVE`:** something is unexplained. Give both facts ("last spend row
  3 Dec; sync ran 14 Dec") and do not say which side stopped.
- **Google:** the database has no status for Google ads, so an early end always gets both facts and no cause.
- **GHL:** compare the last booking with the last contact or message. Later contacts mean the feed is alive and the
  client simply had no bookings; if everything stops on the same day, give both facts.
