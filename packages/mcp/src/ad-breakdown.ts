import { BOOKING_STATUSES, type BookingStatus } from '@koup-agents/contracts';
import { metaReportScope, metaSpendCurrency } from '@koup-agents/db';
import type { Tx } from './db';
import { ToolError } from './errors';
import { adMoney, adPricing } from './money';

const groups = {
  campaign: { id: 'campaign_id', entity: 'campaigns', parent: 'source_account_id', budget: 'e.daily_budget',
    campaign: 'e.id', ownership: 'a.id=x.campaign_id' },
  ad_set: { id: 'ad_set_id', entity: 'ad_sets', parent: 'campaign_id', budget: 'e.daily_budget',
    campaign: 'e.campaign_id', ownership: 'a.id=x.ad_set_id and a.campaign_id=x.campaign_id' },
  ad: { id: 'ad_id', entity: 'ads', parent: 'ad_set_id', budget: 'null::numeric',
    campaign: 'e.campaign_id', ownership: 'a.id=x.ad_id and a.campaign_id=x.campaign_id and a.ad_set_id=x.ad_set_id' },
};

type BookingAmounts = { bookings: number; unpriced: number; cents: string };
type Metrics = BookingAmounts & { spend: number; leads: number; clicks: number; impressions: number };
type Entity = Metrics & { id: string; external_id: string; name: string; status: string | null;
  last_spend_date: string | null; parent_id: string; daily_budget: number | null };
type Result = { n: number; currencies: string[] | null; totals: Metrics; unmatched: BookingAmounts; rows: Entity[] };

function bookingAmounts(b: BookingAmounts) {
  return { bookings: b.bookings, unpriced: b.unpriced, bookingValue: Number(b.cents) / 100 };
}

function metrics({ cents, bookings, unpriced, spend, leads, clicks, impressions, ...rest }: Metrics, available: boolean, currency: string, complete: boolean) {
  const ratio = (n: number) => n ? Math.round(spend / n * 10_000) / 10_000 : null;
  const spent = BigInt(Math.round(spend * 100));
  return {
    ...rest, spend: complete || spend ? spend : null, leads: complete || leads ? leads : null,
    clicks: complete || clicks ? clicks : null, impressions: complete || impressions ? impressions : null,
    cpl: complete ? ratio(leads) : null, cac: complete && available ? ratio(bookings) : null,
    ...(available ? bookingAmounts({ cents, bookings, unpriced }) : { bookings: null, unpriced: null, bookingValue: null }),
    bookingRoas: complete && available && currency === 'USD' && spent > 0n
      ? Number(BigInt(cents) * 1_000_000n / spent) / 1_000_000 : null,
  };
}

export async function adBreakdown(tx: Tx, args: {
  client_id: string; from: string; to: string; level?: keyof typeof groups; statuses?: BookingStatus[]; limit?: number; offset?: number;
}) {
  const { client_id: client, from, to, level = 'ad', offset = 0, limit = 20 } = args;
  const group = groups[level];
  const statuses = BOOKING_STATUSES.filter(s => !args.statuses || args.statuses.includes(s));
  const scope = await metaReportScope(tx,client,to);
  if (!scope) throw new ToolError('NOT_FOUND', 'Client unavailable.');
  const {attributionAvailable:available, metaComplete:complete} = scope.sources;
  // Static level fragments only. Aggregate performance separately, then assign each booking
  // once at the requested level. A campaign match does not need a child ad or ad set.
  const [r] = await tx.unsafe<Result[]>(`
    with campaigns as materialized (
      select c.id,c.source_account_id from koup_data.campaigns c
      join koup_data.meta_spend_accounts s on s.id=c.source_account_id and s.client_id=c.client_id where c.client_id=$1
    ), owned as materialized (
      select e.*,c.source_account_id as account,c.id as campaign from koup_data.${group.entity} e
      join campaigns c on c.id=${group.campaign} where e.client_id=$1
    ), daily as materialized (
      select p.source_account_id,p.campaign_id,p.ad_set_id,p.ad_id,p.date,p.spend,p.clicks,p.impressions,p.reported_leads,p.currency
      from koup_data.ad_daily p where p.client_id=$1 and p.date between $2::date and $3::date
    ), performance as materialized (
      select a.id,p.* from daily p join owned a on a.account=p.source_account_id and a.campaign=p.campaign_id
        and a.id=p.${group.id} ${level === 'ad' ? 'and a.ad_set_id=p.ad_set_id' : ''}
    ), paid as (
      select p.id, sum(p.spend) as spend, sum(p.impressions) as impressions, sum(p.clicks) as clicks,
        sum(p.reported_leads) as leads, max(p.date) filter(where p.spend>0) as last_spend_date
      from performance p group by p.id
    ), appointments as materialized (
      select id,contact_id,booking_value_cents from koup_data.appointments
      where $6::bool and client_id=$1 and not deleted and status=any(string_to_array($5,','))
        and created_at>=($2::date::timestamp at time zone $4)
        and created_at<(($3::date+1)::timestamp at time zone $4)
    ), matches as materialized (
      select appointment_id,contact_id,campaign_id,ad_set_id,ad_id from koup_data.meta_booking_matches
      where $6::bool and client_id=$1
    ), assigned as (
      select b.booking_value_cents,a.id as entity
      from appointments b left join matches x on x.appointment_id=b.id and x.contact_id=b.contact_id
      left join owned a on ${group.ownership}
    ), booked as materialized (
      select entity, count(*) as bookings, count(*) filter(where booking_value_cents is null) as unpriced,
        coalesce(sum(booking_value_cents),0) as cents from assigned group by entity
    ), results as materialized (
      select e.id,e.external_id,e.name,e.status,e.${group.parent} as parent_id,${group.budget} as daily_budget,
        p.last_spend_date,coalesce(p.spend,0) as spend,coalesce(p.impressions,0) as impressions,
        coalesce(p.clicks,0) as clicks,coalesce(p.leads,0) as leads,coalesce(b.bookings,0) as bookings,
        coalesce(b.unpriced,0) as unpriced,coalesce(b.cents,0)::text as cents
      from owned e left join paid p on p.id=e.id left join booked b on b.entity=e.id
      where p.id is not null or b.entity is not null
    ), page as (select * from results order by spend desc,id limit $7 offset $8)
    select count(*)::int as n, jsonb_build_object('spend',coalesce(sum(spend),0),'leads',coalesce(sum(leads),0),
      'impressions',coalesce(sum(impressions),0),'clicks',coalesce(sum(clicks),0),'bookings',coalesce(sum(bookings),0),
      'unpriced',coalesce(sum(unpriced),0),'cents',coalesce(sum(cents::numeric),0)::text) as totals,
      (select array_agg(distinct coalesce(upper(btrim(currency)),'')) from performance where spend<>0) as currencies,
      (select jsonb_build_object('bookings',coalesce(sum(bookings),0),'unpriced',coalesce(sum(unpriced),0),
         'cents',coalesce(sum(cents),0)::text) from booked where entity is null) as unmatched,
      coalesce((select jsonb_agg(p order by p.spend desc,p.id) from page p),'[]') as rows
    from results`, [client, from, to, scope.timezone, statuses.join(','), available, limit, offset]);
  const currency = metaSpendCurrency(r.currencies,scope.currency);
  const totals = scope.sources.visibleMetaAccounts ? metrics(r.totals, available, currency, complete) : null;
  const unmatched = available ? bookingAmounts(r.unmatched) : null;
  return {
    level, from, to, currency, timezone: scope.timezone, statuses, bookingCurrency: 'USD',
    sources: scope.sources, warning: scope.warning,
    basis: 'Meta reporting days and reported leads. GHL creation day in Agency timezone, exact owned Meta matches only. No inferred DM credit. bookingValue sums structured USD prices, excludes missing prices (unpriced) and measures expected value only. unmatched covers all other selected GHL bookings. Totals span all pages.',
    totalRows: r.n, offset, nextOffset: offset + r.rows.length < r.n ? offset + r.rows.length : null,
    totals, unmatched, pricing: adPricing(totals, unmatched),
    rows: r.rows.map(row => metrics(row, available, currency, complete)),
    definitions: adMoney('ad_breakdown'),
  };
}
