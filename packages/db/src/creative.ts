import { metaReportScope, metaSpendCurrency } from './meta-report';
import type { TransactionSql } from 'postgres';
import { BOOKING_STATUSES, type BookingStatus, type CreativeMetrics, type CreativeReport } from '@koup-agents/contracts';

type Amounts = { spend: string; leads: number; bookings: number; unpriced: number; value: string };
type Ad = Amounts & { id: string; name: string; headline: string | null };
type Aggregate = Amounts & { n: number; currencies: string[] | null; ads: Ad[] };

function metrics(row: Amounts, attribution: boolean, currency: string, complete: boolean): CreativeMetrics {
  const spent = BigInt(row.spend);
  const value = BigInt(row.value);
  // Like Advanced Analytics, compute ROAS from cents before rounding the display.
  return {
    spend: Number(spent) / 100, leads: row.leads,
    bookings: attribution ? row.bookings : null,
    unpriced: attribution ? row.unpriced : null,
    bookingValue: attribution ? Number(value) / 100 : null,
    bookingRoas: complete && attribution && currency === 'USD' && spent > 0n
      ? Number(value * 1_000_000n / spent) / 1_000_000 : null,
  };
}

// Both the agent and the human drill-down use the same masked views and the same calculation.
// The caller establishes the acting identity, verifies the report tool grant and bounds the date range.
export async function creativeReport(tx: TransactionSql, args: {
  clientId: string; from: string; to: string; statuses?: BookingStatus[]; limit: number; offset: number;
}) {
  const { clientId, from, to, offset, limit } = args;
  const statuses = BOOKING_STATUSES.filter(s => !args.statuses || args.statuses.includes(s));
  const scope = await metaReportScope(tx,clientId,to);
  if (!scope) return null;
  // Aggregate each source once. Joining raw daily rows to appointments would multiply spend.
  const [r] = await tx<Aggregate[]>`
    with campaigns as materialized (
      select c.id, c.source_account_id from koup_data.campaigns c
      join koup_data.meta_spend_accounts a on a.id=c.source_account_id and a.client_id=c.client_id
      where c.client_id=${clientId}
    ), owned as materialized (
      select a.id,a.ad_set_id,a.campaign_id,a.name,c.source_account_id from koup_data.ads a
      join campaigns c on c.id=a.campaign_id where a.client_id=${clientId}
    ), daily as materialized (
      select ad_id,ad_set_id,campaign_id,source_account_id,currency,spend,reported_leads
      from koup_data.ad_daily where client_id=${clientId} and date between ${from}::date and ${to}::date
    ), performance as materialized (
      select p.* from daily p join owned a on p.ad_id=a.id and p.ad_set_id=a.ad_set_id
        and p.campaign_id=a.campaign_id and p.source_account_id=a.source_account_id
    ), paid as (
      select ad_id as id, round(sum(spend*100))::bigint as spend, round(sum(reported_leads))::int as leads
      from performance group by ad_id
    ), appointments as materialized (
      select id,contact_id,booking_value_cents from koup_data.appointments
      where client_id=${clientId} and not deleted and status=any(${statuses}::text[])
        and created_at >= (${from}::date::timestamp at time zone ${scope.timezone})
        and created_at < ((${to}::date+1)::timestamp at time zone ${scope.timezone})
    ), matches as materialized (
      select appointment_id, contact_id, ad_id, campaign_id, ad_set_id from koup_data.meta_booking_matches
      where client_id=${clientId} and ad_id is not null
    ), booked as (
      select a.id, count(*)::int as bookings, count(*) filter(where b.booking_value_cents is null)::int as unpriced,
             sum(b.booking_value_cents) as value
      from appointments b join matches x on x.appointment_id=b.id and x.contact_id=b.contact_id
      join owned a on a.id=x.ad_id and a.campaign_id=x.campaign_id and a.ad_set_id=x.ad_set_id group by a.id
    ), results as materialized (
      select a.id, left(a.name,120) as name, coalesce(p.spend,0) as spend, coalesce(p.leads,0) as leads,
             coalesce(b.bookings,0) as bookings, coalesce(b.unpriced,0) as unpriced, coalesce(b.value,0) as value
      from owned a left join paid p on p.id=a.id left join booked b on b.id=a.id
      where p.spend<>0 or p.leads>0 or b.bookings>0
    ), page as (select * from results order by spend desc,id limit ${limit} offset ${offset})
    select count(*)::int as n, coalesce(sum(spend),0)::text as spend, coalesce(sum(leads),0)::int as leads,
      coalesce(sum(bookings),0)::int as bookings, coalesce(sum(value),0)::text as value, coalesce(sum(unpriced),0)::int as unpriced,
      (select array_agg(distinct coalesce(upper(btrim(currency)),'')) from performance where spend<>0) as currencies,
      coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'spend',p.spend::text,'leads',p.leads,
        'value',p.value::text,'bookings',p.bookings,'unpriced',p.unpriced,'headline',left(c.title,100)) order by p.spend desc,p.id)
        from page p left join (select ad_id,min(title) as title from koup_data.ad_creatives
          where client_id=${clientId} and ad_id in (select id from page) group by ad_id) c on c.ad_id=p.id), '[]') as ads
    from results`;
  if (!r) throw new Error('Creative aggregation returned no totals');
  const currency = metaSpendCurrency(r.currencies,scope.currency);
  const {attributionAvailable:available,metaComplete:complete} = scope.sources;
  return {
    client: scope.name, from, to, currency, timezone: scope.timezone, statuses,
    sources: scope.sources, warning:scope.warning,
    totalAds: r.n, totals: metrics(r, available, currency, complete),
    rows: r.ads.map(ad => ({ adId: ad.id, ad: ad.name, headline: ad.headline, ...metrics(ad, available, currency, complete) })),
    nextOffset: offset + r.ads.length < r.n ? offset + r.ads.length : null,
  } satisfies CreativeReport & {warning?:string};
}
