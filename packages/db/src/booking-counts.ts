import type { BookingCounts, BookingCountsReport } from '@koup-agents/contracts';
import type { TransactionSql } from 'postgres';
import { maskDigits } from './mask';

type Clock = Pick<BookingCountsReport, 'timezone' | 'timezoneSource'> & {
  name: string; locations: number; yesterday: string;
};
type Observed = { created: number; cancelled: number; deleted: number };

// A zero subset (e.g. no cancellations among three bookings) is observable.
// An absent cohort cannot establish zero activity without a sync watermark.
function counts({created, cancelled, deleted}: Observed): BookingCounts {
  return {
    created: created || null,
    cancelled: created ? cancelled : null,
    remaining: created ? created - cancelled : null,
    deleted: created || deleted ? deleted : null,
  };
}

export async function bookingCounts(tx: TransactionSql, clientId: string, requested?: string,
  period?: {from: string; to: string}): Promise<(BookingCountsReport & {yesterday:string}) | 'invalid_timezone' | null> {
  // Resolve names (including aliases) against the same database that buckets
  // timestamps. AT TIME ZONE alone also accepts ambiguous abbreviations and POSIX offsets.
  const [clock] = await tx<Clock[]>`
    select c.name, b.locations, z.name as timezone, choice.source as "timezoneSource",
           to_char((statement_timestamp() at time zone z.name)::date - 1, 'YYYY-MM-DD') as yesterday
    from koup_data.clients c join koup_data.booking_clocks b using (client_id)
    cross join lateral (values
      (1, 'requested', ${requested ?? null}::text),
      (2, 'client', b.timezone),
      (3, 'agency_fallback', nullif(c.reporting_timezone,'UTC')),
      (4, 'utc_fallback', 'UTC')
    ) choice(priority, source, zone)
    join pg_catalog.pg_timezone_names z on lower(z.name) = lower(choice.zone)
    where c.client_id = ${clientId} and c.ghl_complete
      and (z.name = 'UTC' or (z.name like '%/%' and z.name not like 'posix/%' and z.name not like 'right/%'))
    order by choice.priority limit 1`;
  if (!clock) return null;
  if (requested !== undefined && clock.timezoneSource !== 'requested') return 'invalid_timezone';
  const {timezone, timezoneSource, locations, yesterday} = clock;
  const {from, to} = period ?? {from:yesterday, to:yesterday};

  // The bounded UTC envelope can be pushed down to the foreign table. The
  // local date join supplies the exact half-open days even if midnight repeats
  // or is skipped. Count an appointment once, independent of calendar joins.
  const days = await tx<(Observed & {date:string; checked_at:Date})[]>`
    with days as (
      select ${from}::date + n as day from generate_series(0, ${to}::date - ${from}::date) n
    ), cohort as (
      select a.id, min(d.day) as day, bool_or(a.deleted is true) as deleted,
             bool_or(a.status = 'cancelled') as cancelled
      from koup_data.appointments a join days d on (a.created_at at time zone ${timezone})::date = d.day
      where a.client_id = ${clientId}
        and a.created_at >= ((${from}::date - 1)::timestamp at time zone 'UTC')
        and a.created_at < ((${to}::date + 2)::timestamp at time zone 'UTC')
      group by a.id
    )
    select to_char(d.day,'YYYY-MM-DD') as date, statement_timestamp() as checked_at,
           count(a.id) filter (where not a.deleted)::int as created,
           count(a.id) filter (where not a.deleted and a.cancelled)::int as cancelled,
           count(a.id) filter (where a.deleted)::int as deleted
    from days d left join cohort a using (day)
    where exists(select from koup_data.clients where client_id = ${clientId} and ghl_complete)
    group by d.day order by d.day`;
  if (!days.length) return null;
  const total = days.reduce((sum, day) => ({
    created: sum.created + day.created, cancelled: sum.cancelled + day.cancelled, deleted: sum.deleted + day.deleted,
  }), {created:0, cancelled:0, deleted:0});
  // Source connection coverage, the global ad data date and a read timestamp
  // cannot certify GHL sync or the age of the protected copy.
  return {
    from, to, timezone, timezoneSource, yesterday, name:'booking_counts', client:maskDigits(clock.name),
    totals:counts(total),
    coverage:{
      source:'GHL', locations, connectionsComplete:true, status:'unverified',
      checkedAt:days[0].checked_at.toISOString(), lastSyncAt:null, copyAsOf:null,
    },
    rows:days.map(day => ({date:day.date, ...counts(day)})),
  };
}
