import { bookingCounts, metaReportScope, metaSpendCurrency, MetaSpendError } from '@koup-agents/db';
import { previousBookingPeriod, type BookingCountsReport } from '@koup-agents/contracts';
import type { Tx } from './db';
import { ToolError } from './errors';
import { META_DAYS, bookingComparison, checkedPeriod, outboundEnd, speedToLead } from './reports';

// performance_review: one bounded read for "How did <client> do, why did it change,
// what next?". It reuses booking_counts with its comparison, the client_summary Meta
// aggregate and speed_to_lead, each on its own clock, for 1–7 local days and the
// equal immediately preceding period. Sections report observations only.

const DAY = 86_400_000;
const MAX_DAYS = 7;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
type Period = { from: string; to: string };
type Args = { from?: string; to?: string; timezone?: string };
type Clock = { timezone: string; timezoneSource: BookingCountsReport['timezoneSource']; yesterday: string };

function requestedPeriod(a: Args): Period | undefined {
  const end = a.to ?? a.from;
  if (end === undefined) return undefined;
  const period = checkedPeriod(a.from ?? end, end);
  if ((Date.parse(period.to) - Date.parse(period.from)) / DAY + 1 > MAX_DAYS) {
    throw new ToolError('LIMIT', `performance_review covers 1 to ${MAX_DAYS} calendar days.`);
  }
  return period;
}

// Without a complete GHL connection there is no client booking clock. Label the
// agency or UTC fallback in the same way as booking_counts.
async function fallbackClock(tx: Tx, client: string, requested?: string): Promise<Clock> {
  const [clock] = await tx<Clock[]>`
    select z.name as timezone, choice.source as "timezoneSource",
           to_char((statement_timestamp() at time zone z.name)::date - 1, 'YYYY-MM-DD') as yesterday
    from koup_data.clients c cross join lateral (values
      (1, 'requested', ${requested ?? null}::text),
      (3, 'agency_fallback', nullif(c.reporting_timezone,'UTC')),
      (4, 'utc_fallback', 'UTC')
    ) choice(priority, source, zone)
    join pg_catalog.pg_timezone_names z on lower(z.name) = lower(choice.zone)
    where c.client_id = ${client}
      and (z.name = 'UTC' or (z.name like '%/%' and z.name not like 'posix/%' and z.name not like 'right/%'))
    order by choice.priority limit 1`;
  if (!clock) throw new ToolError('NOT_FOUND', 'Client unavailable.');
  if (requested !== undefined && clock.timezoneSource !== 'requested') throw new ToolError('INVALID', 'Use an IANA timezone such as America/Denver.');
  return clock;
}

async function metaSection(tx: Tx, client: string, current: Period, previous: Period) {
  const [now, before] = [await metaReportScope(tx, client, current.to), await metaReportScope(tx, client, previous.to)];
  if (!now || !before) throw new ToolError('NOT_FOUND', 'Client unavailable.');
  if (!now.sources.visibleMetaAccounts) {
    return { available: false as const, reason: 'No enabled Meta spend connection for this client.', current: null, previous: null };
  }
  // One read for both adjacent windows.
  const rows = await tx.unsafe(`select to_char(m.date,'YYYY-MM-DD') as date, m.spend, m.leads, m.currencies from (${META_DAYS}) m`,
    [client, previous.from, current.to] as never[]) as unknown as { date: string; spend: string | null; leads: string | null; currencies: string[] | null }[];
  let currency: string | null = null, mixed: string | undefined;
  try { currency = metaSpendCurrency([...new Set(rows.flatMap(r => r.currencies ?? []))], now.currency); }
  catch (e) { if (!(e instanceof MetaSpendError)) throw e; mixed = e.message; }
  function window(p: Period, scope: typeof now) {
    const days = rows.filter(r => r.date >= p.from && r.date <= p.to);
    const complete = scope!.sources.metaComplete;
    // Same rule as client_summary: zero is observed only with complete, synced Meta data.
    const observed = (n: number) => complete || n ? n : null;
    const spend = Math.round(days.reduce((s, r) => s + Number(r.spend ?? 0), 0) * 100) / 100;
    const leads = days.reduce((s, r) => s + Number(r.leads ?? 0), 0);
    return { from: p.from, to: p.to, spend: mixed ? null : observed(spend), leads: observed(leads),
      daysWithRows: days.length, complete, sync: scope!.sources.metaSync };
  }
  return {
    available: true as const, clock: 'Meta ad account days', currency,
    current: window(current, now), previous: window(previous, before),
    ...(now.warning || mixed ? { warning: [mixed, now.warning].filter(Boolean).join(' ') } : {}),
  };
}

export async function performanceReview(tx: Tx, client: string, a: Args) {
  const period = requestedPeriod(a);
  const counted = await bookingCounts(tx, client, a.timezone, period);
  if (counted === 'invalid_timezone') throw new ToolError('INVALID', 'Use an IANA timezone such as America/Denver.');
  const clock: Clock = counted ?? await fallbackClock(tx, client, a.timezone);
  const { from, to } = counted ?? period ?? { from: clock.yesterday, to: clock.yesterday };
  const compare = previousBookingPeriod({ from, to });
  if (!compare) throw new ToolError('INVALID', 'The preceding period is outside supported calendar dates.');
  const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
  const finished = to <= clock.yesterday;

  let bookings;
  if (counted) {
    const { baseline, changes, comparisonBasis } = await bookingComparison(tx, client, counted, clock.yesterday, compare);
    bookings = { available: true as const, totals: counted.totals, baseline: { totals: baseline.totals }, changes, comparisonBasis,
      unknownDays: counted.rows.filter(r => r.created === null).length, coverage: counted.coverage };
  } else {
    bookings = { available: false as const, reason: 'No complete GHL connection for this client. Booking counts are unavailable.',
      totals: null, baseline: null, changes: null };
  }
  const meta = await metaSection(tx, client, { from, to }, compare);

  // speed_to_lead reads GHL contacts and messages, so it needs the same complete connection.
  const utcToday = iso(Date.now());
  let sales;
  if (counted) {
    sales = { available: true as const, clock: 'UTC contact creation days',
      current: await speedToLead({ tx, cid: client, from, to }), previous: await speedToLead({ tx, cid: client, ...compare }),
      cohortFinished: to < utcToday, followUpWindowClosed: outboundEnd(from, to) < utcToday };
  } else {
    sales = { available: false as const, reason: 'No complete GHL connection for this client. Lead follow-up is unavailable.', current: null, previous: null };
  }

  const warnings = [
    clock.timezoneSource.endsWith('_fallback') ? `No single verified client timezone. Dates use the ${clock.timezoneSource === 'agency_fallback' ? 'agency' : 'UTC'} fallback ${clock.timezone}. State it or ask for one.` : '',
    finished ? '' : 'The current period includes an unfinished or future local day. Figures are partial and changes are withheld.',
    sales.available && !sales.followUpWindowClosed ? 'The outbound follow-up window is still open, so contacted counts can still rise.' : '',
    bookings.available ? 'Null means unknown, never zero. GHL sync and copy time are unknown.' : '',
    !bookings.available || !meta.available ? 'Unavailable sections are not zero.' : '',
  ].filter(Boolean);

  return {
    from, to, timezone: clock.timezone, compare, timezoneSource: clock.timezoneSource,
    bookings, meta, sales,
    basis: `Observations for ${days} day(s) against the equal immediately preceding period. Bookings are distinct GHL creations by local day on ${clock.timezone}: cancelled is the current status of that group, remaining is created minus cancelled, deletions are separate. ` +
      'Meta spend and reported leads use ad account days, without attributed bookings. Sales follow-up uses GHL contacts by UTC creation day: contacted includes automation, human.* is a staff proxy and cannot show delivery or reading. ' +
      'Each source has its own clock and freshness. A change alone cannot establish its cause. Offer further permitted reports only if the person wants a deeper investigation.',
    coverage: { days, finished, clocks: { bookings: clock.timezone, meta: 'account day', sales: 'UTC' },
      sources: { bookings: bookings.available ? 'unverified' : 'unavailable', meta: meta.available ? meta.current.sync : 'unavailable', sales: sales.available ? 'unverified' : 'unavailable' } },
    warning: warnings.join(' '),
  };
}
