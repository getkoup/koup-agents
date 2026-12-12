import { entityRecords, maskDigits, creativeReport, uploadOverview, uploadRecords, bookingOverview } from '@koup-agents/db';
import { type EntityKind, reportPeriod, type BookingStatus, type BookingDimension, type UploadDimension } from '@koup-agents/contracts';
import { callFn, type Tx } from './db';
import { ToolError } from './errors';

export interface ReportArgs { entity?:EntityKind; name: string; client_id: string; dimension?: BookingDimension | UploadDimension; task_stage?: string; update_of?: number; from?: string; to?: string; level?: 'ad' | 'ad_set' | 'campaign'; limit?: number; stale_days?: number; offset?: number; statuses?: BookingStatus[] }

const DAY = 86_400_000;
const mins = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const div = (a: number, b: number): number | null => (b === 0 ? null : Math.round((a / b) * 10_000) / 10_000);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dstr = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
const q = <T = Record<string, unknown>>(tx: Tx, sql: string, params: unknown[]) => tx.unsafe(sql, params as never[]) as unknown as Promise<T[]>;

interface Ctx { tx: Tx; cid: string; from: string; to: string; dataAsOf: string; currency: string; cities: string[]; client: { client_id: string; ordinal: number; name: string }; limit: number }

export async function runReport(tx: Tx, a: ReportArgs) {
  const info = await callFn(tx, 'client_info', { client_id: a.client_id }); // NOT_FOUND when out of scope
  if (a.entity && a.name!=='record_list') throw new ToolError('INVALID','Only record_list accepts entity.');
  if (a.name === 'creative_uploads') {
    const dimension = a.dimension ?? 'stage';
    if (a.statuses || a.from || a.to || !['stage','variation','offer'].includes(dimension)) {
      throw new ToolError('INVALID','Agent 1 is a current snapshot. Omit dates and statuses. Group by stage, variation or offer.');
    }
    const scope = { clientId:a.client_id, agent:null, dimension:dimension as UploadDimension };
    const result = await uploadOverview(tx,{...scope,offset:0,limit:20});
    if (!result) throw new ToolError('NOT_FOUND','Client unavailable.');
    const stage = a.task_stage ?? 'in_queue';
    const tasks = await uploadRecords(tx,{...scope,dimension:'stage',key:stage==='all'?undefined:stage,
      offset:a.offset ?? 0,limit:Math.min(a.limit ?? 8,12)});
    return { ...result, groupNextOffset:result.nextOffset, taskStage:stage, offset:tasks.offset, nextOffset:tasks.nextOffset,
      basis:'Agent 1 current snapshot. total counts creative tasks. amount counts linked files. in_queue alone means pending upload. Only active jobs need attention. Uploaded includes verified jobs closed after review. Production and untracked are separate. Aggregates cover all stages. Rows use taskStage. More groups and file details are available in the artifact.',
      rows:tasks.rows.map(({id,title,variation,offer,files,upload,stage,verification,due})=>({id,title,variation,offer,files,upload,stage,verification,due})) };
  }
  if (a.task_stage || (a.dimension && a.name !== 'booking_breakdown')) throw new ToolError('INVALID','Choose dimensions and stage for the correct report.');
  const dataAsOf: string = info.data_as_of ?? iso(Date.now() - DAY);
  const period = reportPeriod(a.from, a.to ?? dataAsOf);
  if (period === 'invalid') throw new ToolError('INVALID', 'from and to must be YYYY-MM-DD dates.');
  if (period === 'reversed') throw new ToolError('INVALID', 'to must not be before from.');
  if (period === 'limit') throw new ToolError('LIMIT', 'The date range may span at most 92 days.');
  const { from, to } = period;
  if (a.name==='record_list') {
    if (!a.entity || a.statuses || a.level) throw new ToolError('INVALID','Specify one entity type for record_list.');
    await callFn(tx,'check_tool',{tool:'query_data'});
    const [source] = await tx`select name,ghl_complete,meta_complete from koup_data.clients where client_id=${a.client_id}`;
    if (!source || !(a.entity==='contact'?source.ghl_complete:source.meta_complete))
      throw new ToolError('NOT_FOUND','Source is unavailable or incomplete.');
    const page = await entityRecords(tx,{clientId:a.client_id,entity:a.entity,from,to,offset:a.offset??0,limit:Math.min(a.limit??10,20)});
    // Contact fields and form answers are read on demand by the permitted viewer.
    const personal = a.entity==='contact' || a.entity==='lead';
    return {client:maskDigits(source.name),from,to,name:a.name,entity:a.entity,offset:page.offset,nextOffset:page.nextOffset,
      basis:'The app shows the paged table and View details. Summarize briefly. Do not paste IDs, contacts or a duplicate table. Leads are individual form submissions, separate from platform lead totals.',
      rows:page.rows.map(r=>personal ? {kind:r.kind} : {id:r.id,name:r.title,summary:r.subtitle})};
  }
  const ctx: Ctx = { tx, cid: a.client_id, from, to, dataAsOf, currency: info.currency, cities: info.service_area_cities ?? [], client: info.client, limit: a.limit ?? 20 };
  if (a.name === 'booking_breakdown') {
    const dimension = a.dimension ?? 'source';
    if (a.statuses || !['source','day','status','service'].includes(dimension)) throw new ToolError('INVALID','Group bookings by source, status, service or day.');
    const result = await bookingOverview(tx,{clientId:a.client_id,from,to,dimension:dimension as BookingDimension,offset:a.offset ?? 0,limit:Math.min(a.limit ?? 20,25)});
    if (!result) throw new ToolError('NOT_FOUND','Complete GHL connection required for booking details.');
    return { ...result, basis:'GHL created UTC, non-deleted excluding cancelled. amount is expected USD from structured prices. missing counts unpriced bookings. Empty key means unlabeled. DM is included, based only on DM, DM lead or direct message source labels. View opens records in chat.' };
  }
  if (a.name !== 'creative_performance' && (a.offset !== undefined || a.statuses !== undefined)) {
    throw new ToolError('INVALID', 'Only creative_performance supports offset and statuses.');
  }
  switch (a.name) {
    case 'creative_performance': {
      const result = await creativeReport(tx, {
        clientId: a.client_id, from, to, statuses: a.statuses, offset: a.offset ?? 0, limit: Math.min(a.limit ?? 10, 25),
      });
      if (!result) throw new ToolError('NOT_FOUND', 'Client unavailable.');
      return {
        ...result, offset: a.offset ?? 0,
        basis: 'Advanced Analytics Meta ads with spend, leads or attributed bookings. Windsor DM conversations or non-DM form leads. Exact GHL ad matches by booking creation day. bookingValue sums structured prices in USD, not collections. Unpriced bookings add no value. Totals cover every page.',
        ...(result.sources.attributionAvailable ? {} : { warning: 'Attribution unavailable. Check ad accounts and GHL locations. Missing metrics are unknown.' }),
      };
    }
    case 'client_summary': return clientSummary(ctx);
    case 'ad_breakdown': return adBreakdown(ctx, a.level ?? 'ad');
    case 'speed_to_lead': return speedToLead(ctx);
    case 'appointment_outcomes': return appointmentOutcomes(ctx);
    case 'stuck_opportunities': return stuckOpportunities(ctx, a.stale_days ?? 7);
    case 'lead_quality': return leadQuality(ctx);
    case 'lead_sources': return leadSources(ctx);
    default: throw new ToolError('INVALID', `Unknown report ${a.name}.`);
  }
}

// Leads = conversations for DM campaigns, instant forms otherwise. Bookings = appointments created in the range (UTC days, the agency
// reporting timezone) that are not deleted and not cancelled: the same rule as koup-platform's daily report (dailyReportSync.ts).
async function periodTotals(c: Ctx, from: string, to: string) {
  const [p] = await q<{ spend: string; leads: string }>(c.tx,
    `select coalesce(sum(spend), 0) as spend, coalesce(sum(reported_leads), 0) as leads
     from koup_data.ad_daily where client_id = $1::uuid and date between $2::date and $3::date`, [c.cid, from, to]);
  const [b] = await q<{ n: string }>(c.tx,
    `select count(*) as n from koup_data.appointments where client_id = $1::uuid and created_at >= $2::date and created_at < $3::date + 1
       and not coalesce(deleted, false) and status <> 'cancelled'`, [c.cid, from, to]);
  const spend = num(p?.spend), leads = num(p?.leads), bookings = num(b?.n);
  return { spend, leads, bookings, cpl: div(spend, leads), cac: div(spend, bookings) };
}

async function clientSummary(c: Ctx) {
  const days = (Date.parse(c.to) - Date.parse(c.from)) / DAY + 1;
  const cur = await periodTotals(c, c.from, c.to);
  const prev = await periodTotals(c, iso(Date.parse(c.from) - days * DAY), iso(Date.parse(c.from) - DAY));
  const byDay = await q<{ d: unknown; spend: string; leads: string; bookings: string; goal: string | null }>(c.tx,
    `select g.d::date as d,
       (select coalesce(sum(spend), 0) from koup_data.ad_daily where client_id = $1::uuid and date = g.d::date) as spend,
       (select coalesce(sum(reported_leads), 0) from koup_data.ad_daily where client_id = $1::uuid and date = g.d::date) as leads,
       (select count(*) from koup_data.appointments where client_id = $1::uuid and created_at >= g.d::date and created_at < g.d::date + 1
          and not coalesce(deleted, false) and status <> 'cancelled') as bookings,
       coalesce((select max(daily_goal) from koup_data.daily_bookings where client_id = $1::uuid and metric_date = g.d::date),
                (select daily_booking_goal from koup_data.clients where client_id = $1::uuid)) as goal
     from generate_series($2::date, $3::date, interval '1 day') g(d) order by 1`, [c.cid, c.from, c.to]);
  const goal = byDay.reduce((s, r) => s + num(r.goal), 0);
  return {
    client: c.client, from: c.from, to: c.to, currency: c.currency, bookings: { actual: cur.bookings, goal }, spend: cur.spend, leads: cur.leads, cpl: cur.cpl, cac: cur.cac,
    by_day: byDay.map((r) => ({ date: dstr(r.d), spend: num(r.spend), leads: num(r.leads), bookings: num(r.bookings), goal: r.goal === null ? null : num(r.goal) })),
    prev: { spend: prev.spend, leads: prev.leads, bookings: prev.bookings, cpl: prev.cpl, cac: prev.cac },
  };
}

async function adBreakdown(c: Ctx, level: 'ad' | 'ad_set' | 'campaign') {
  const cfg = {
    ad: { perf: 'ad_id', entity: 'ads', parent: 'e.ad_set_id', budget: 'null::numeric', ownership: 'a.id=x.ad_id and a.campaign_id=x.campaign_id and a.ad_set_id=x.ad_set_id' },
    ad_set: { perf: 'ad_set_id', entity: 'ad_sets', parent: 'e.campaign_id', budget: 'e.daily_budget', ownership: 'a.id=x.ad_set_id and a.campaign_id=x.campaign_id' },
    campaign: { perf: 'campaign_id', entity: 'campaigns', parent: 'e.source_account_id', budget: 'e.daily_budget', ownership: 'a.id=x.campaign_id' },
  }[level];
  const [scope] = await c.tx`select reporting_timezone,attribution_available from koup_data.clients where client_id=${c.cid}`;
  if (!scope) throw new ToolError('NOT_FOUND', 'Client unavailable.');
  const rows = await q<Record<string, unknown>>(c.tx,
    `with perf as materialized (
       select ${cfg.perf} as id, sum(spend) as spend, sum(impressions) as impressions, sum(clicks) as clicks,
              sum(reported_leads) as leads, max(date) filter (where spend > 0) as last_spend_date
       from koup_data.ad_daily where client_id = $1::uuid and date between $2::date and $3::date group by 1),
     booked as materialized (
       select id from koup_data.appointments where client_id=$1::uuid and not deleted
         and created_at>=($2::date::timestamp at time zone $4)
         and created_at<(($3::date+1)::timestamp at time zone $4)),
     owned as materialized (
       select * from koup_data.${cfg.entity} where client_id=$1::uuid),
     matches as materialized (
       select appointment_id,ad_id,ad_set_id,campaign_id from koup_data.attribution
       where client_id=$1::uuid and source='meta' and match_level='exact' and appointment_id is not null),
     bk as (
       select a.id, count(*) as bookings from matches x
       join booked b on b.id=x.appointment_id
       join owned a on ${cfg.ownership} group by 1)
     select e.id, e.external_id, e.name, e.status, ${cfg.parent} as parent_id, ${cfg.budget} as daily_budget,
            p.spend, p.impressions, p.clicks, p.leads, p.last_spend_date, case when $5::bool then coalesce(b.bookings, 0) end as bookings
     from owned e left join perf p on p.id=e.id left join bk b on b.id=e.id where p.id is not null or b.id is not null
     order by p.spend desc nulls last limit ${Math.min(c.limit, 50)}`, [c.cid, c.from, c.to, scope.reporting_timezone, scope.attribution_available]);
  return {
    level, from: c.from, to: c.to, currency: c.currency,
    rows: rows.map((r) => {
      const spend = num(r.spend), leads = num(r.leads), bookings = r.bookings === null ? null : num(r.bookings);
      return { id: r.id, external_id: r.external_id, name: r.name, status: r.status, last_spend_date: r.last_spend_date ? dstr(r.last_spend_date) : null, parent_id: r.parent_id, daily_budget: r.daily_budget === null ? null : num(r.daily_budget),
               spend, impressions: num(r.impressions), clicks: num(r.clicks), leads, cpl: div(spend, leads), bookings, cac: bookings === null ? null : div(spend, bookings) };
    }),
  };
}

async function speedToLead(c: Ctx) {
  // Messages are read from the range start to a few days after the range end, capped at 92 days.
  const end = iso(Math.min(Date.parse(c.to) + 3 * DAY, Date.parse(c.from) + 91 * DAY));
  const [r] = await q<Record<string, unknown>>(c.tx,
    // Both sides are fetched once (materialized): joining the two foreign-table views directly makes the planner loop
    // over messages per contact, which took 45 s on the real copy.
    `with ct as materialized (
       select contact_key, created_at from koup_data.contacts where client_id = $1::uuid and created_at >= $2::date and created_at < $3::date + 1),
     outb as materialized (
       select contact_key, date_added, coalesce(source, '') <> 'workflow' as human from koup_data.messages where client_id = $1::uuid and direction = 'outbound'
         and date_added >= $2::date and date_added < $4::date + 1),
     lead as (
       select ct.contact_key, ct.created_at, min(o.date_added) as first_out, min(o.date_added) filter (where o.human) as first_human
       from ct left join outb o on o.contact_key = ct.contact_key and o.date_added >= ct.created_at
       group by ct.contact_key, ct.created_at)
     select count(*) as leads, count(first_out) as contacted,
            count(*) filter (where first_out <= created_at + interval '5 minutes') as within_5m,
            count(*) filter (where first_out <= created_at + interval '1 hour') as within_1h,
            percentile_cont(0.5) within group (order by extract(epoch from (first_out - created_at)) / 60) as median_minutes,
            count(first_human) as human_contacted,
            count(*) filter (where first_human <= created_at + interval '5 minutes') as human_within_5m,
            count(*) filter (where first_human <= created_at + interval '1 hour') as human_within_1h,
            percentile_cont(0.5) within group (order by extract(epoch from (first_human - created_at)) / 60) as human_median_minutes
     from lead`, [c.cid, c.from, c.to, end]);
  const leads = num(r?.leads), contacted = num(r?.contacted);
  return { from: c.from, to: c.to, leads, contacted, within_5m: num(r?.within_5m), within_1h: num(r?.within_1h),
           median_minutes: mins(r?.median_minutes), never_contacted: leads - contacted,
           // Any outbound message counts above, including automated "workflow" texts. A person (app or phone, SMS or call):
           human: { contacted: num(r?.human_contacted), within_5m: num(r?.human_within_5m), within_1h: num(r?.human_within_1h), median_minutes: mins(r?.human_median_minutes) },
           note: 'contacted/within_* include automated workflow messages; human.* counts only staff messages and calls.' };
}

async function appointmentOutcomes(c: Ctx) {
  const rows = await q<{ status: string; n: string }>(c.tx,
    `select status, count(*) as n from koup_data.appointments where client_id = $1::uuid and starts_at >= $2::date and starts_at < $3::date + 1
       and not coalesce(deleted, false) group by 1`, [c.cid, c.from, c.to]);
  const by: Record<string, number> = { new: 0, confirmed: 0, showed: 0, cancelled: 0, noshow: 0, invalid: 0 };
  for (const r of rows) by[r.status] = num(r.n);
  const total = Object.values(by).reduce((s, n) => s + n, 0);
  const held = by.showed! + by.noshow!;
  return { from: c.from, to: c.to, total, by_status: by, show_rate: div(by.showed!, held), no_show_rate: div(by.noshow!, held) };
}

async function stuckOpportunities(c: Ctx, staleDays: number) {
  const cutoff = iso(Date.parse(c.dataAsOf) - staleDays * DAY);
  const rows = await q<{ pipeline_id: string; pipeline_stage_id: string; n: string; oldest: string }>(c.tx,
    `select pipeline_id, pipeline_stage_id, count(*) as n, ($3::date - min(updated_at)::date) as oldest
     from koup_data.opportunities where client_id = $1::uuid and status = 'open' and updated_at < $2::date
     group by 1, 2 order by n desc limit 50`, [c.cid, cutoff, c.dataAsOf]);
  return { stale_days: staleDays, as_of: c.dataAsOf, count: rows.reduce((s, r) => s + num(r.n), 0),
           by_stage: rows.map((r) => ({ pipeline_id: r.pipeline_id, pipeline_stage_id: r.pipeline_stage_id, count: num(r.n), oldest_days: num(r.oldest) })) };
}

// Lead quality on the real copy: contact city is almost never filled in GHL, so location comes from the Meta lead form
// (koup_data.leads.area_answer / city). out_of_area = leads that answered "no" to "do you live in or near <area>?".
// When no lead answered that question, fall back to typed cities (form, then contact) versus the service area list.
async function leadQuality(c: Ctx) {
  const [t] = await q<Record<string, string>>(c.tx,
    `select count(*) as leads, count(area_answer) as answered_area, count(*) filter (where area_answer = 'no') as said_no,
            count(*) filter (where area_answer = 'yes') as said_yes, count(nullif(btrim(city), '')) as with_city
     from koup_data.leads where client_id = $1::uuid and occurred_at >= $2::date and occurred_at < $3::date + 1`, [c.cid, c.from, c.to]);
  const [ct] = await q<Record<string, string>>(c.tx,
    `select count(*) as contacts, count(nullif(btrim(city), '')) as with_city from koup_data.contacts
     where client_id = $1::uuid and created_at >= $2::date and created_at < $3::date + 1`, [c.cid, c.from, c.to]);
  const cities = await q<{ city: string; n: string }>(c.tx,
    `select city, count(*) as n from (
       select initcap(btrim(city)) as city from koup_data.leads where client_id = $1::uuid and occurred_at >= $2::date and occurred_at < $3::date + 1 and nullif(btrim(city), '') is not null
       union all
       select initcap(btrim(city)) from koup_data.contacts where client_id = $1::uuid and created_at >= $2::date and created_at < $3::date + 1 and nullif(btrim(city), '') is not null) x
     group by 1 order by 2 desc, 1 limit 10`, [c.cid, c.from, c.to]);
  const formLeads = num(t?.leads), answered = num(t?.answered_area), saidNo = num(t?.said_no);
  const withCity = num(t?.with_city) + num(ct?.with_city);
  const lower = c.cities.map((x) => String(x).toLowerCase());
  const inArea = (city: string) => lower.some((a) => city.toLowerCase().includes(a) || a.includes(city.toLowerCase()));
  let out: number | null = null;
  let basis: string;
  let gap: string | undefined;
  if (answered > 0) {
    out = saidNo;
    basis = `${answered} of ${formLeads} form leads answered the "do you live in or near the service area?" question; ${saidNo} said no.`;
  } else if (withCity > 0 && c.cities.length > 0) {
    out = cities.filter((r) => !inArea(r.city)).reduce((s, r) => s + num(r.n), 0);
    basis = `Based on ${withCity} typed cities (top 10 shown) compared with the service area list.`;
  } else {
    basis = 'No location answers.';
    gap = formLeads + num(ct?.contacts) === 0 ? 'No leads in this range.'
      : c.cities.length === 0 && withCity > 0 ? 'No service area cities are set for this client.'
      : 'No lead in this range answered a location question and no contact city is recorded.';
  }
  const end = iso(Math.min(Date.parse(c.to), Date.parse(c.from) + 91 * DAY));
  const sample = await q<{ date_added: Date; body_masked: string | null }>(c.tx,
    `select date_added, body_masked from koup_data.messages where client_id = $1::uuid and direction = 'inbound'
       and date_added >= $2::date and date_added < $3::date + 1 and body_masked is not null order by date_added desc limit 10`, [c.cid, c.from, end]);
  return { from: c.from, to: c.to, leads: formLeads, contacts: num(ct?.contacts), service_area_cities: c.cities, out_of_area: out,
           location: { answered_area_question: answered, said_in_area: num(t?.said_yes), said_not_in_area: saidNo, with_city: withCity, basis },
           by_city: cities.map((r) => ({ city: r.city, count: num(r.n), in_service_area: c.cities.length ? inArea(r.city) : null })),
           sample_inbound: sample.map((r) => ({ date_added: r.date_added.toISOString(), body_masked: maskDigits(r.body_masked ?? '') })), ...(gap ? { data_gap: gap } : {}) };
}

async function leadSources(c: Ctx) {
  const rows = await q<{ source: string; leads: string; bookings: string }>(c.tx,
    `with l as (select coalesce(nullif(source, ''), 'unknown') as source, count(*) as leads from koup_data.contacts
                where client_id = $1::uuid and created_at >= $2::date and created_at < $3::date + 1 group by 1),
          b as (select coalesce(nullif(ct.source, ''), 'unknown') as source, count(*) as bookings
                from koup_data.appointments a left join koup_data.contacts ct on ct.id = a.contact_id and ct.client_id = $1::uuid
                where a.client_id = $1::uuid and a.created_at >= $2::date and a.created_at < $3::date + 1 and not coalesce(a.deleted, false) and a.status <> 'cancelled' group by 1)
     select coalesce(l.source, b.source) as source, coalesce(l.leads, 0) as leads, coalesce(b.bookings, 0) as bookings
     from l full join b on b.source = l.source order by 2 desc, 1`, [c.cid, c.from, c.to]);
  return { from: c.from, to: c.to, rows: rows.map((r) => ({ source: r.source, leads: num(r.leads), bookings: num(r.bookings) })) };
}
