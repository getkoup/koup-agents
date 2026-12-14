import { metaReportScope, metaSpendCurrency, entityRecords, maskDigits, creativeReport, uploadOverview, uploadRecords, bookingOverview, bookingCounts } from '@koup-agents/db';
import { withGaps } from './gaps';
import { GHL_REPORTS, previousBookingPeriod, reportPeriod, type BookingCounts, type BookingCountsReport, type BookingDimension, type UploadDimension } from '@koup-agents/contracts';
import type { z } from 'zod/v4';
import { bookingCountsSchema, bookingReportSchema, REPORT_CLOCKS, reportArgumentsHint, TIMEZONE_REPORTS, type ReportName, type TOOL_SPECS } from './schemas';
import { performanceReview } from './performance-review';
import { callFn, type Tx } from './db';
import { squarePayments } from './square';
import { adBreakdown } from './ad-breakdown';
import { calculationReport } from './calculation';
import { ToolError } from './errors';
import { adMoney, adPricing, bookingBreakdownMoney, bookingPricing } from './money';

export type ReportArgs = z.infer<typeof TOOL_SPECS.report.schema>;

const DAY = 86_400_000;
const mins = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const div = (a: number, b: number): number | null => (b === 0 ? null : Math.round((a / b) * 10_000) / 10_000);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const q = <T = Record<string, unknown>>(tx: Tx, sql: string, params: unknown[]) => tx.unsafe(sql, params as never[]) as unknown as Promise<T[]>;

interface Ctx { tx: Tx; cid: string; from: string; to: string; dataAsOf: string; cities: string[]; client: { client_id: string; ordinal: number; name: string }; limit: number }

export function checkedPeriod(from: string | undefined, to: string) {
  const period = reportPeriod(from, to);
  if (period === 'invalid') throw new ToolError('INVALID', 'from and to must be YYYY-MM-DD dates.');
  if (period === 'reversed') throw new ToolError('INVALID', 'to must not be before from.');
  if (period === 'limit') throw new ToolError('LIMIT', 'The date range may span at most 92 days.');
  return period;
}

export async function readBookings(tx: Tx, client: string, zone?: string, period?: {from:string; to:string}) {
  const result = await bookingCounts(tx,client,zone,period);
  if (!result) throw new ToolError('NOT_FOUND', 'Complete GHL connection required. Check the client locations in Settings.');
  if (result === 'invalid_timezone') throw new ToolError('INVALID', 'Use an IANA timezone such as America/Denver.');
  return result;
}

/** Baseline totals and changes on the current clock, shared by booking_counts and performance_review. */
export async function bookingComparison(tx: Tx, client: string, result: BookingCountsReport, yesterday: string, compare: {from:string; to:string}) {
  const prior = await readBookings(tx,client,result.timezone,compare);
  const incomplete = result.to > yesterday || prior.to > prior.yesterday;
  const reason = result.rows.length !== prior.rows.length ? 'Unequal calendar spans.'
    : incomplete ? 'A window includes an unfinished or future local day.' : null;
  return {
    baseline:{totals:prior.totals, coverage:prior.coverage},
    changes:reason ? null : bookingChanges(result,prior),
    comparisonBasis:reason
      ? reason + ' Show the observed totals with their dates separately. No delta or percentage.'
      : 'Observed totals on the same clock. Delta is current minus baseline. Withhold changes for any metric with unknown days. Percent is unavailable for a zero baseline.',
  };
}

function bookingChanges(current: BookingCountsReport, baseline: BookingCountsReport) {
  function change(key: keyof BookingCounts) {
    // A non-null observed total may still span days with no known cohort.
    const currentUnknownDays = current.rows.filter(row => row[key] === null).length;
    const baselineUnknownDays = baseline.rows.filter(row => row[key] === null).length;
    const value = current.totals[key], prior = baseline.totals[key];
    const delta = currentUnknownDays || baselineUnknownDays || value === null || prior === null ? null : value - prior;
    const percent = delta === null || !prior ? null : Math.round(delta * 10_000 / prior) / 100;
    return {delta, percent, currentUnknownDays, baselineUnknownDays};
  }
  return {created:change('created'), cancelled:change('cancelled'), remaining:change('remaining'), deleted:change('deleted')};
}

const CALCULATION_KEYS = ['name','client_id','from','to','calculation_name','calculation_source','calculation_version'];

/**
 * The arguments a report actually uses: timezone is dropped for every report except booking_counts and
 * performance_review, which are the only ones with a selectable clock. Evidence records these, not the raw call.
 */
export function reportArgsUsed<T extends Record<string, unknown>>(a: T): T {
  if (a.timezone === undefined || TIMEZONE_REPORTS.includes(a.name as ReportName)) return a;
  const { timezone: _ignored, ...used } = a;
  return used as T;
}

/**
 * Runs one report and restates the coverage it computed as gaps[] (W5). An argument error names the arguments the
 * report does not take and the exact list it accepts; a timezone it has no use for is ignored, and the result says which clock
 * its figures use instead (clockNote), so the model can state it.
 */
export async function runReport(tx: Tx, a: ReportArgs) {
  const used = reportArgsUsed(a);
  let body;
  try {
    body = await reportBody(tx, used);
  } catch (e) {
    if (e instanceof ToolError && e.code === 'INVALID' && !e.cause && !e.message.includes(' accepts client_id')) {
      throw new ToolError('INVALID', `${e.message} ${reportArgumentsHint(used)}`);
    }
    throw e;
  }
  const result = withGaps(body, a.name);
  if (used === a) return result;
  const clock = REPORT_CLOCKS[a.name as keyof typeof REPORT_CLOCKS];
  return { clockNote: `timezone ${JSON.stringify(a.timezone)} was not used: ${a.name} has a fixed clock. Its figures use ${clock}. Say so when you give them; only booking_counts and performance_review take a timezone.`, ...result };
}

async function reportBody(tx: Tx, a: ReportArgs) {
  const info = await callFn(tx, 'client_info', { client_id: a.client_id }); // NOT_FOUND when out of scope
  const pinned = a.calculation_name !== undefined || a.calculation_source !== undefined || a.calculation_version !== undefined;
  if (a.name === 'calculation') {
    if (Object.keys(a).some(key => !CALCULATION_KEYS.includes(key)) || !a.from || !a.to ||
        !a.calculation_name || !a.calculation_source || !a.calculation_version) {
      throw new ToolError('INVALID', 'Pass client_id, explicit from and to, and the exact calculation_name, calculation_source and calculation_version only.');
    }
    const period = checkedPeriod(a.from, a.to);
    return calculationReport(tx, { ...period, client_id: a.client_id, calculation_name: a.calculation_name,
      calculation_source: a.calculation_source, calculation_version: a.calculation_version });
  }
  if (pinned) throw new ToolError('INVALID', 'Only the calculation report accepts a calculation reference.');
  if (a.name === 'booking_counts') {
    const {name, ...args} = a;
    if (!bookingReportSchema.safeParse(args).success) throw new ToolError('INVALID', 'Use client_id, optional dates, an IANA timezone and an optional comparison only.');
    // Resolve yesterday on the effective clock, independently of the global ad data date.
    const end = a.to ?? a.from;
    const period = end === undefined ? undefined : checkedPeriod(a.from ?? end, end);
    const explicit = typeof a.compare === 'object' ? checkedPeriod(a.compare.from,a.compare.to) : undefined;
    const {yesterday, ...result} = await readBookings(tx,a.client_id,a.timezone,period);
    const fallback = result.timezoneSource.endsWith('_fallback')
      ? 'No single verified client timezone. State the fallback zone or ask for one. ' : '';
    const output = {
      ...result,
      basis:'Distinct GHL appointments by local creation day. Deleted appointments are excluded and counted separately. Cancelled is the current status of those created, even if cancelled later. Remaining is created minus cancelled.',
      warning:fallback + 'Observed counts only. GHL sync and copy time are unknown. checkedAt is the read time. Null means unknown, never zero.',
    };
    if (!a.compare) return output;
    const compare = explicit ?? previousBookingPeriod(result);
    if (!compare) throw new ToolError('INVALID','The preceding period is outside supported calendar dates.');
    const comparison = await bookingComparison(tx,a.client_id,result,yesterday,compare);
    // Keep both windows in the bounded event header. Only the current report
    // needs daily rows, even when each period covers the full 92 days.
    const {from,to,timezone,rows,...current} = output;
    return { from,to,timezone,compare, ...current, client:current.client.slice(0,160), ...comparison, rows };
  }
  if (a.name === 'performance_review') {
    const {name, ...args} = a;
    if (!bookingCountsSchema.safeParse(args).success) throw new ToolError('INVALID', 'performance_review accepts client_id, optional from, to and an IANA timezone only.');
    return performanceReview(tx, a.client_id, args);
  }
  if (a.compare !== undefined) throw new ToolError('INVALID', 'Only booking_counts accepts compare.');
  if (a.update_of && (a.name==='ad_breakdown' || a.name==='creative_performance')) {
    if (!a.from || !a.to || !a.statuses || (a.name==='ad_breakdown' && !a.level)) {
      throw new ToolError('INVALID','Repeat from, to, statuses and the ad_breakdown level on revisions. For an unfiltered report specify all six statuses.');
    }
  }
  if (a.update_of && a.name==='square_payments' && (!a.from || !a.to)) {
    throw new ToolError('INVALID','Repeat from and to when revising Square totals.');
  }
  if (a.level && a.name !== 'ad_breakdown' && !(a.name === 'creative_performance' && a.level === 'ad')) {
    throw new ToolError('INVALID', 'Use ad_breakdown with the requested level for campaign, ad set or ad metrics.');
  }
  if (a.stale_days !== undefined && a.name!=='stuck_opportunities') throw new ToolError('INVALID','Only stuck_opportunities accepts stale_days.');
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
      basis:'Agent 1 current snapshot. total counts creative tasks. amount counts linked files. in_queue alone means pending upload. Only active jobs need attention. Uploaded includes verified jobs closed after review. Production and untracked are separate. Aggregates cover all stages. Rows use taskStage. Use these counts in chat. Users can choose Save as artifact for details.',
      rows:tasks.rows.map(({id,title,variation,offer,files,upload,stage,verification,due})=>({id,title,variation,offer,files,upload,stage,verification,due})) };
  }
  if (a.task_stage || (a.dimension && a.name !== 'booking_breakdown')) throw new ToolError('INVALID','Choose dimensions and stage for the correct report.');
  const dataAsOf: string = info.data_as_of ?? iso(Date.now() - DAY);
  const period = checkedPeriod(a.from, a.to ?? dataAsOf);
  const { from, to } = period;
  if (a.name==='record_list') {
    if (!a.entity || a.statuses || a.level) throw new ToolError('INVALID','Specify one entity type for record_list.');
    await callFn(tx,'check_tool',{tool:'query_data'});
    const [source] = await tx`select name,ghl_complete,meta_complete from koup_data.clients where client_id=${a.client_id}`;
    if (!source || !(a.entity==='contact'?source.ghl_complete:source.meta_complete))
      throw new ToolError('NOT_FOUND','Source is unavailable or incomplete.');
    const offset = a.offset ?? 0, limit = Math.min(a.limit ?? 10,20);
    const base = {client:maskDigits(source.name),from,to,name:a.name,entity:a.entity,offset};
    if (a.entity==='contact' || a.entity==='lead') {
      // The chat only needs daily counts. Keep individual records behind the separate viewer permission check.
      const events = a.entity==='contact' ? 'koup_data.contacts' : 'koup_data.leads';
      const stamp = a.entity==='contact' ? 'created_at' : 'occurred_at';
      const days = await q<{day:string; count:number}>(tx,
        `select to_char(${stamp} at time zone 'UTC','YYYY-MM-DD') as day,count(*)::int as count
         from ${events} where client_id=$1 and ${stamp}>=($2::date::timestamp at time zone 'UTC')
           and ${stamp}<(($3::date+1)::timestamp at time zone 'UTC') group by 1 order by 1`,
        [a.client_id,from,to]);
      return {...base,total:days.reduce((sum,r)=>sum+r.count,0),rows:days.slice(offset,offset+limit),
        nextOffset:offset+limit<days.length ? offset+limit : null,
        basis:'Total across the whole period. Rows count contacts created or individual form submissions by UTC day. Form submissions differ from Meta reported leads. Keep personal details private. Users can choose Save as artifact for details.'};
    }
    const page = await entityRecords(tx,{clientId:a.client_id,entity:a.entity,from,to,offset,limit});
    return {...base,nextOffset:page.nextOffset,
      basis:'List names and relevant figures in chat. Follow nextOffset for additional rows. Users can choose Save as artifact for details.',
      rows:page.rows.map(r=>({id:r.id,name:r.title,summary:r.subtitle}))};
  }
  const ctx: Ctx = { tx, cid: a.client_id, from, to, dataAsOf, cities: info.service_area_cities ?? [], client: info.client, limit: a.limit ?? 20 };
  if (a.name === 'booking_breakdown') {
    const dimension = a.dimension ?? 'source';
    if (a.statuses || !['source','day','status','service'].includes(dimension)) throw new ToolError('INVALID','Group bookings by source, status, service or day.');
    const result = await bookingOverview(tx,{clientId:a.client_id,from,to,dimension:dimension as BookingDimension,offset:a.offset ?? 0,limit:Math.min(a.limit ?? 20,25)});
    if (!result) throw new ToolError('NOT_FOUND','Complete GHL connection required for booking details.');
    const byDay = dimension === 'day';
    return { ...result,
      pricing: bookingPricing(result, byDay),
      basis: 'GHL created UTC, non-deleted excluding cancelled. amount is expected USD from structured prices. missing counts unpriced bookings. Empty key means unlabeled. DM is included, based only on DM, DM lead or direct message source labels. dm, dmValue and dmMissing are full-period totals. ' +
        (byDay ? 'Each groups[].key is an observed UTC day with its own dm, dmValue and dmMissing. Absent days are unobserved. ' : '') +
        'dmMissing counts DM bookings without a structured price. Use totals and groups in chat. Users can choose Save as artifact for details.',
      definitions: bookingBreakdownMoney(byDay),
    };
  }
  if (a.name === 'ad_breakdown') return adBreakdown(tx, { ...a, from, to });
  if (a.name !== 'creative_performance' && (a.offset !== undefined || a.statuses !== undefined)) {
    throw new ToolError('INVALID', 'Use ad_breakdown or creative_performance for status filters and paging.');
  }
  if (GHL_REPORTS.includes(a.name)) {
    const [source] = await tx`select ghl_complete,meta_complete from koup_data.clients where client_id=${a.client_id}`;
    if (!source?.ghl_complete) throw new ToolError('NOT_FOUND','Complete GHL connection required. Check the client locations in Settings.');
    if (a.name==='lead_quality' && !source.meta_complete) {
      throw new ToolError('NOT_FOUND','Lead quality needs complete Meta and GHL connections. Use lead_sources for GHL contact counts.');
    }
  }
  switch (a.name) {
    case 'square_payments':
      if (a.limit !== undefined) throw new ToolError('INVALID','Square totals accept client and dates only.');
      return squarePayments(tx, a.client_id, period);
    case 'creative_performance': {
      const result = await creativeReport(tx, {
        clientId: a.client_id, from, to, statuses: a.statuses, offset: a.offset ?? 0, limit: Math.min(a.limit ?? 10, 25),
      });
      if (!result) throw new ToolError('NOT_FOUND', 'Client unavailable.');
      // The detail viewer has numeric display fields. Chat must not turn a
      // missing period into observed zero activity when a source is behind.
      const observed = <T extends {spend:number; leads:number}>(row:T) =>
        ({...row,spend:row.spend || null,leads:row.leads || null});
      return {
        ...result, offset: a.offset ?? 0,
        ...(result.sources.metaComplete ? {} : {totals:observed(result.totals),rows:result.rows.map(observed)}),
        pricing: adPricing(result.totals),
        basis: 'Advanced Analytics Meta ads with spend, leads or attributed bookings. Windsor DM conversations, website leads or instant forms. Exact GHL ad matches by booking creation day. bookingValue sums structured prices in USD, not collections. Unpriced bookings add no value. Totals cover every page.',
        definitions: adMoney('creative_performance'),
      };
    }
    case 'client_summary': return clientSummary(ctx);
    case 'speed_to_lead': return speedToLead(ctx);
    case 'appointment_outcomes': return appointmentOutcomes(ctx);
    case 'stuck_opportunities': return stuckOpportunities(ctx, a.stale_days ?? 7);
    case 'lead_quality': return leadQuality(ctx);
    case 'lead_sources': return leadSources(ctx);
    default: throw new ToolError('INVALID', `Unknown report ${a.name}.`);
  }
}

// Meta spend and reported leads by ad account day for $1 between $2 and $3,
// visible Windsor spend accounts only. Currencies are checked by metaSpendCurrency.
export const META_DAYS = `
      select p.date, sum(p.spend) as spend, sum(p.reported_leads) as leads,
        array_agg(distinct coalesce(upper(btrim(p.currency)),'')) filter(where p.spend<>0) as currencies
      from koup_data.ad_daily p join koup_data.meta_spend_accounts s
        on s.id=p.source_account_id and s.client_id=p.client_id
      where p.client_id=$1 and p.date between $2::date and $3::date group by 1`;

// Read each fact table once for both windows. Aggregating before joining prevents
// one day's ad rows from multiplying its bookings. Daily operations use UTC.
// A UTC day without any non-deleted GHL creation is unknown, not zero: a connected
// GHL source certifies neither its sync nor the age of the protected copy.
async function clientSummary(c: Ctx) {
  const scope = await metaReportScope(c.tx,c.cid,c.to);
  if (!scope) throw new ToolError('NOT_FOUND','Client unavailable.');
  const days = (Date.parse(c.to) - Date.parse(c.from)) / DAY + 1;
  const start = iso(Date.parse(c.from) - days * DAY);
  type Day = { date:string; finished:boolean; spend:string; leads:string; created:string; bookings:string; goal:string|null; currencies:string[]|null };
  const rows = await q<Day>(c.tx, `
    with ads as (${META_DAYS}), appointments as (
      select (created_at at time zone 'UTC')::date as date,count(*) as created,
        count(*) filter(where status<>'cancelled') as n
      from koup_data.appointments where client_id=$1 and not coalesce(deleted,false)
        and created_at>=($2::date::timestamp at time zone 'UTC')
        and created_at<(($3::date+1)::timestamp at time zone 'UTC') group by 1
    ), goals as (
      select metric_date as date,max(daily_goal) as goal from koup_data.daily_bookings
      where client_id=$1 and metric_date between $2::date and $3::date group by 1
    )
    select to_char(d,'YYYY-MM-DD') as date, d < (statement_timestamp() at time zone 'UTC')::date as finished,
      a.spend, a.leads, a.currencies, b.created, b.n as bookings,
      coalesce(g.goal,(select daily_booking_goal from koup_data.clients where client_id=$1)) as goal
    from generate_series($2::date::timestamp,$3::date::timestamp,interval '1 day') d
      left join ads a on a.date=d left join appointments b on b.date=d left join goals g on g.date=d
    order by d`, [c.cid, start, c.to]);
  const currency = metaSpendCurrency([...new Set(rows.flatMap(r => r.currencies ?? []))],scope.currency);
  const {metaComplete,ghlComplete} = scope.sources;
  const observed = (n:number) => metaComplete || n ? n : null;
  // All-cancelled creations are an observed zero. No creation or deleted-only is unknown.
  const byDay = rows.map(r => ({
    date:r.date, spend:observed(num(r.spend)), leads:observed(num(r.leads)),
    bookings:ghlComplete && num(r.created) > 0 ? num(r.bookings) : null, goal:r.goal == null ? null : num(r.goal),
  }));
  type Period = typeof byDay;
  function coverage(period: Period, finished: boolean) {
    const missing = ghlComplete ? period.filter(r=>r.bookings===null).map(r=>r.date) : [];
    const observedDays = ghlComplete ? period.length - missing.length : 0;
    const status = !ghlComplete ? 'unavailable' : !observedDays ? 'unknown' : missing.length ? 'partial' : 'complete';
    const figure = status==='complete' ? 'observed_total' : status==='partial' ? 'observed_subtotal' : 'unknown';
    return { from:period[0]!.date, to:period.at(-1)!.date, days:period.length, finished, status, figure,
      bookings:observedDays ? period.reduce((s,r)=>s+num(r.bookings),0) : null,
      observedDays, missingDays:period.length - observedDays, missingDates:ghlComplete ? missing : null };
  }
  function totals(period: Period, booked: ReturnType<typeof coverage>) {
    const spend = Math.round(period.reduce((s,r)=>s+num(r.spend),0)*100)/100;
    const leads = period.reduce((s,r)=>s+num(r.leads),0);
    return { spend:observed(spend), leads:observed(leads), bookings:booked.bookings,
      cpl:metaComplete ? div(spend,leads) : null,
      // A future sync timestamp could pass the Meta cutoff, so check each window independently.
      cac:metaComplete && booked.finished && booked.status==='complete' ? div(spend,booked.bookings!) : null };
  }
  const current = byDay.slice(days), previous = byDay.slice(0,days);
  const now = coverage(current,rows.at(-1)!.finished), before = coverage(previous,rows[days-1]!.finished);
  const {bookings,...delivery} = totals(current,now);
  const goal = current.some(r=>r.goal===null) ? null : current.reduce((s,r)=>s+num(r.goal),0);
  const comparable = now.finished && before.finished && now.status==='complete' && before.status==='complete';
  return {
    client:c.client, from:c.from, to:c.to, currency,
    bookings:{actual:bookings, goal, figure:now.figure, coverage:now.status, observedDays:now.observedDays, missingDays:now.missingDays},
    ...delivery,
    sources:scope.sources, warning:scope.warning,
    ghl:ghlComplete
      ? {status:'unverified', lastSyncAt:null, copyAsOf:null, note:'GHL connected. Sync and copy age are unknown.'}
      : {status:'unavailable', lastSyncAt:null, copyAsOf:null, note:'GHL disabled or incomplete. Bookings are unavailable.'},
    bookingCoverage:{
      current:now, previous:before,
      change:comparable ? now.bookings! - before.bookings! : null,
      basis:'GHL creations by UTC day, excluding deleted and cancelled. A day without any non-deleted creation is unknown, never zero. ' +
        'All-cancelled days are an observed zero. A partial figure is the subtotal of observed days only. ' +
        'Change requires two finished UTC windows with every day observed. Otherwise explain missing or unfinished days. ' +
        'CAC requires complete Meta data and a finished UTC window with every booking day observed, with a positive booking total.',
    },
    by_day:current, prev:totals(previous,before),
  };
}

// Messages are read from the range start to a few days after the range end, capped at 92 days.
export const outboundEnd = (from: string, to: string) => iso(Math.min(Date.parse(to) + 3 * DAY, Date.parse(from) + 91 * DAY));

export async function speedToLead(c: Pick<Ctx, 'tx' | 'cid' | 'from' | 'to'>) {
  const end = outboundEnd(c.from, c.to);
  const after = (day: string) => iso(Date.parse(day) + DAY);
  const [r] = await q<Record<string, unknown>>(c.tx,
    // Both sides are fetched once (materialized): joining the two foreign-table views directly makes the planner loop
    // over messages per contact, which took 45 s on the real copy. Every bound is an explicit UTC instant.
    // Human follows Platform first_human_at: outbound, source exactly 'app' and a sender
    // (staff_key is md5(external_user_id), so it is non-null exactly when the sender is).
    // Platform makes the external ID unique per mapping. Use that pair on both sides
    // and exclude missing or ambiguous identities defensively within the bounded cohort.
    `with ct as materialized (
       select reply_key, created_at from koup_data.contacts where client_id = $1::uuid
         and created_at >= ($2::date::timestamp at time zone 'UTC') and created_at < (($3::date + 1)::timestamp at time zone 'UTC')),
     keyed as (
       select reply_key, count(*) as n, min(created_at) as created_at from ct group by reply_key),
     outb as materialized (
       select reply_key, date_added, source = 'app' and staff_key is not null as human from koup_data.messages
       where client_id = $1::uuid and direction = 'outbound'
         and date_added >= ($2::date::timestamp at time zone 'UTC') and date_added < (($4::date + 1)::timestamp at time zone 'UTC')),
     lead as (
       select k.reply_key, k.created_at, min(o.date_added) as first_out, min(o.date_added) filter (where o.human) as first_human
       from keyed k left join outb o on o.reply_key = k.reply_key and o.date_added >= k.created_at
       where k.reply_key is not null and k.n = 1
       group by k.reply_key, k.created_at)
     select count(*) as leads, count(first_out) as contacted,
            count(*) filter (where first_out <= created_at + interval '5 minutes') as within_5m,
            count(*) filter (where first_out <= created_at + interval '1 hour') as within_1h,
            percentile_cont(0.5) within group (order by extract(epoch from (first_out - created_at)) / 60) as median_minutes,
            count(first_human) as human_contacted,
            count(*) filter (where first_human <= created_at + interval '5 minutes') as human_within_5m,
            count(*) filter (where first_human <= created_at + interval '1 hour') as human_within_1h,
            percentile_cont(0.5) within group (order by extract(epoch from (first_human - created_at)) / 60) as human_median_minutes,
            (select coalesce(sum(n), 0) from keyed where reply_key is null or n > 1) as excluded
     from lead`, [c.cid, c.from, c.to, end]);
  const leads = num(r?.leads), contacted = num(r?.contacted), excluded = num(r?.excluded);
  return { from: c.from, to: c.to, leads, contacted, within_5m: num(r?.within_5m), within_1h: num(r?.within_1h),
           median_minutes: mins(r?.median_minutes), never_contacted: leads - contacted,
           human: { contacted: num(r?.human_contacted), within_5m: num(r?.human_within_5m), within_1h: num(r?.human_within_1h), median_minutes: mins(r?.human_median_minutes) },
           note: `GHL contacts created from ${c.from}T00:00Z to before ${after(c.to)}T00:00Z (UTC). ` +
             `${leads} of ${leads + excluded} contacts evaluated, ${excluded} excluded for missing or ambiguous identity within a location. ` +
             (leads ? '' : 'No eligible contacts. Both response rates and timing are unavailable. ') +
             `Outbound query window from each creation through ${end} UTC (before ${after(end)}T00:00Z, 92-day cap). ` +
             'Query bounds do not guarantee coverage. GHL sync and copy times are unknown. ' +
             'contacted and timing use the first outbound message or call, including automation. ' +
             'human.contacted counts contacts with at least one staff-linked outbound activity. human.* times the first such activity ' +
             '(source app with a non-null sender). This proxy cannot prove delivery, reading or actual human contact. ' +
             'never_contacted means no outbound was observed in that window.' };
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
  const rows = await q<{ pipeline_id: string; pipeline_stage_id: string; n: string; oldest: string; total:string; stages:string }>(c.tx,
    `select pipeline_id, pipeline_stage_id, count(*) as n, ($3::date - min(updated_at)::date) as oldest,
            sum(count(*)) over () as total, count(*) over () as stages
     from koup_data.opportunities where client_id = $1::uuid and status = 'open' and updated_at < $2::date
     group by 1, 2 order by n desc, pipeline_id, pipeline_stage_id limit 50`, [c.cid, cutoff, c.dataAsOf]);
  return { stale_days: staleDays, as_of: c.dataAsOf, count: num(rows[0]?.total), totalStages:num(rows[0]?.stages),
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
