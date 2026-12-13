'use client';
import { useState, type ReactNode } from 'react';
import { cx, Disclosure, Notice, Segmented } from '../ui';
import { BriefTable, type BriefColumn } from './BriefTable';
import { Icon } from '../icons';
import type { AdNumbers, AdsData, BookingsData, BriefContent, BriefReport, Pair, ResponseData, Section, Unavailable } from './api';
import { cash, count, inZone, range, ratio, shortDay, wait, weekDay } from './format';

/** One saved copy. Laid out with container queries, so it fits the page and a chat side pane. */
export function ReportView({ report, timezone }: { report: BriefReport; timezone: string }) {
  return report.content ? <ReportContent key={report.id} content={report.content} timezone={timezone} /> : null;
}

export function ReportContent({ content:c, timezone, dashboard=false }: { content: BriefContent; timezone:string; dashboard?:boolean }) {
  const { period } = c;
  return (
    <article className="@container fade-in">
      <h3 className="font-display text-[22px] leading-snug text-fg @xl:text-[26px]">{c.headline}</h3>
      <p className="mt-2 text-[12.5px] text-muted">{range(period.from, period.to)}, compared with {range(period.previousFrom, period.previousTo)}</p>
      {c.unchangedData && <Notice className="mt-4" icon="clock">No newer data has arrived since your last copy. The numbers still end on {shortDay(period.to)}.</Notice>}

      <Part title="Bookings" section={c.bookings}>{(d) => <Bookings d={d} days={period.days} />}</Part>
      <Part title="Ad spend" section={c.ads}>{(d) => <Ads d={d} />}</Part>
      <Part title="Response times" section={c.response}>{(d) => <Responses d={d} timezone={timezone} />}</Part>

      <footer className="mt-8 border-t border-line pt-3 text-[12px] leading-relaxed text-muted">
        <p>Data through {shortDay(period.to)}. Days are counted in UTC. {c.bookings.state === 'ready' && 'Bookings count appointments created in the period, excluding cancellations.'}</p>
        <p className="mt-1 flex items-start gap-1.5"><Icon name="lock" size={12} className="mt-[3px] shrink-0" />{dashboard ? 'Each viewer sees only the figures their account can access.' : 'Only you can open this copy. What it shows follows your current access.'}</p>
      </footer>
    </article>
  );
}

function Part<T>({ title, section, children }: { title: string; section: Section<T>; children: (d: T) => ReactNode }) {
  if (section.state === 'unavailable' && section.reason === 'off') return null;
  return (
    <section className="mt-8">
      <h4 className="mb-3 text-[15px] font-semibold">{title}</h4>
      {section.state === 'ready' ? children(section) : <Missing s={section} />}
    </section>
  );
}
const Missing = ({ s }: { s: Unavailable }) => <Notice tone={s.reason === 'access' ? 'lock' : s.reason === 'error' ? 'warn' : 'neutral'}>{s.message}</Notice>;

/* ------------------------------------------------------------------ Tiles */
type Better = 'up' | 'down' | 'neither';
function Change({ now, before, better, text }: { now: number | null; before: number | null; better: Better; text: string }) {
  const diff = now !== null && before !== null ? now - before : 0;
  const good = better === 'neither' || diff === 0 ? null : diff > 0 === (better === 'up');
  return (
    <span className="flex items-center gap-1 text-[12px] text-muted">
      {diff !== 0 && <Icon name={diff > 0 ? 'arrowUp' : 'arrowDown'} size={12} strokeWidth={2} className={good === null ? 'text-muted' : good ? 'text-ok' : 'text-danger'} />}
      <span className="sr-only">{diff > 0 ? 'Up.' : diff < 0 ? 'Down.' : ''}</span>{text}
    </span>
  );
}
function Tile({ label, now, before, show, better = 'neither' }: { label: string; now: number | null; before: number | null; show: (n: number | null) => string; better?: Better }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface px-3.5 py-3">
      <p className="text-[12.5px] text-muted">{label}</p>
      <p className="mt-0.5 text-[22px] font-semibold leading-tight">{show(now)}</p>
      {before !== null && <div className="mt-1"><Change now={now} before={before} better={better} text={`from ${show(before)}`} /></div>}
    </div>
  );
}
const Tiles = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">{children}</div>;
const whole = (v: number | null) => (v === null ? '-' : count(v));
const percent = (v: number | null) => (v === null ? '-' : `${Math.round(v * 100)}%`);
const per100 = (p: Pair, of: Pair, key: keyof Pair) => { const r = ratio(p[key], of[key]); return r === null ? null : Math.round(r * 1000) / 10; };

/* ------------------------------------------------------------------ Bookings */
function Bookings({ d, days }: { d: BookingsData; days: number }) {
  const [by, setBy] = useState<'service' | 'source'>('service');
  return (
    <>
      <Tiles>
        <Tile label="Bookings" now={d.bookings.current} before={d.bookings.previous} show={whole} better="up" />
        <Tile label="New contacts" now={d.contacts.current} before={d.contacts.previous} show={whole} better="up" />
        <Tile label="Bookings per 100 contacts" now={per100(d.bookings, d.contacts, 'current')} before={per100(d.bookings, d.contacts, 'previous')} show={whole} better="up" />
        <Tile label="Cancelled" now={d.cancelled.current} before={d.cancelled.previous} show={whole} better="down" />
      </Tiles>
      {d.pricing && <div className="mt-3 rounded-xl bg-sunken px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-1.5">
          <h5 className="text-[13.5px] font-medium">Expected booking value</h5>
          <span className="tabular text-[18px] font-semibold">{d.pricing.priced.current ?
            (d.pricing.amountCents.current / 100).toLocaleString(undefined,{style:'currency',currency:'USD'})
            : d.bookings.current ? 'No prices available' : 'No bookings'}</span>
        </div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          {count(d.pricing.priced.current)} of {count(d.bookings.current)} bookings have a price.
          {' '}Based on GHL creation dates in UTC, excluding cancellations. This estimate does not confirm payment.
        </p>
      </div>}
      <DailyChart rows={d.byDay} days={days} />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <h5 className="text-[13.5px] font-medium">What was booked</h5>
        <Segmented size="sm" label="Group bookings by" value={by} onChange={setBy} options={[{ id: 'service', label: 'By service' }, { id: 'source', label: 'By lead source' }]} />
      </div>
      <Rows key={by} label={by === 'service' ? 'Service' : 'Lead source'}
        drill={by === 'service' ? 'Lead source' : 'Service'} empty="No bookings in either period."
        rows={by === 'service' ? d.byService : d.bySource} size={(r: Pair & { label: string }) => r} items={r => r.items}
        columns={[
          { name: 'Bookings', numeric: true, value: r => r.current, show: r => count(r.current) },
          { name: 'Before', numeric: true, value: r => r.previous, show: r => count(r.previous) },
        ]} />
    </>
  );
}

function DailyChart({ rows, days }: { rows: BookingsData['byDay']; days: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...rows.flatMap((r) => [r.bookings, r.previousBookings]));
  const step = max <= 4 ? 1 : max <= 10 ? 5 : 10 ** Math.floor(Math.log10(max)) * (max / 10 ** Math.floor(Math.log10(max)) <= 2 ? 0.5 : max / 10 ** Math.floor(Math.log10(max)) <= 5 ? 1 : 2);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const h = (v: number) => `${(v / top) * 100}%`;
  const active = hover === null ? null : rows[hover];
  return (
    <figure className="mt-5">
      <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="text-[13.5px] font-medium">Bookings per day</span>
        <span className="flex items-center gap-3 text-[12px] text-muted">
          <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-[2px] bg-accent" />This period</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-[2px] bg-faint" />{days === 1 ? 'Day' : days+' days'} before</span>
        </span>
      </figcaption>
      <p aria-live="polite" className="tabular mt-1 min-h-[18px] text-[12px] text-muted">
        {active ? <>{weekDay(active.date)}: <b className="font-medium text-fg">{count(active.bookings)}</b>. {weekDay(active.previousDate)}: <b className="font-medium text-fg">{count(active.previousBookings)}</b>.</> : 'Tap or focus a day to compare bookings.'}
      </p>
      <div className="mt-2 flex gap-2">
        <div aria-hidden="true" className="tabular relative h-[132px] w-6 shrink-0 text-right text-[11px] text-faint">
          {ticks.map((t) => <span key={t} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: h(t) }}>{count(t)}</span>)}
        </div>
        <div className="relative h-[132px] min-w-0 flex-1" onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => <span key={t} aria-hidden="true" className="absolute inset-x-0 h-px bg-line" style={{ bottom: h(t) }} />)}
          <div className="absolute inset-0 flex">
            {rows.map((r, i) => (
              <button key={r.date} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => setHover(i)}
                aria-label={`${weekDay(r.date)}: ${r.bookings} bookings. ${weekDay(r.previousDate)}: ${r.previousBookings}.`}
                className={cx('focus-ring-inset flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] rounded-md px-[2px] transition-colors', hover === i && 'bg-hover/70')}>
                <span className="w-full max-w-[14px] rounded-t-[4px] bg-faint" style={{ height: h(r.previousBookings) }} />
                <span className="w-full max-w-[14px] rounded-t-[4px] bg-accent" style={{ height: h(r.bookings) }} />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div aria-hidden="true" className="ml-8 mt-1.5 flex justify-between text-[11px] text-faint"><span>{rows[0] && shortDay(rows[0].date)}</span><span>{rows.length > 0 && shortDay(rows[rows.length - 1].date)}</span></div>
      <Disclosure label="Show as a table" className="mt-2">
        <BriefTable label="Bookings per day" rows={rows} columns={[
          { name: 'Day', value: r => r.date, show: r => weekDay(r.date) },
          { name: 'Bookings', numeric: true, value: r => r.bookings, show: r => count(r.bookings) },
          { name: 'Compared with', value: r => r.previousDate, show: r => weekDay(r.previousDate) },
          { name: 'Previous bookings', numeric: true, value: r => r.previousBookings, show: r => count(r.previousBookings) },
        ]} />
      </Disclosure>
    </figure>
  );
}

/* ------------------------------------------------------------------ Rows with a drill-down */
const SHOWN = 5;

/** The bar shows this period. The thin mark shows the previous period. */
function Rows<T extends { label: string }, Group extends T>({ label, drill, empty, rows, size, items, columns, extra }: {
  label: string; drill: string; empty: string; rows: Group[];
  size: (r: T) => Pair; items: (r: Group) => T[]; columns: BriefColumn<T>[];
  extra?: (r: T) => { name: string; value: string }[];
}) {
  if (!rows.length) return <p className="mt-3 text-[13px] text-muted">{empty}</p>;
  const max = Math.max(...rows.flatMap(r => [size(r).current, size(r).previous]), 0);
  function nameColumn(name: string, peak: number): BriefColumn<T> {
    const width = (n: number) => `${peak > 0 ? Math.max(0, Math.min(100, n / peak * 100)) : 0}%`;
    return { name, value: r => r.label, cell: r => (
      <>
        {r.label}
        <span aria-hidden="true" className="relative mt-1 block h-[6px] w-full">
          <span className="absolute inset-y-0 left-0 rounded-r-[4px] bg-accent" style={{ width: width(size(r).current) }} />
          {size(r).previous > 0 && <span className="absolute -inset-y-[2px] w-[2px] -translate-x-full bg-fg/55" style={{ left: width(size(r).previous) }} />}
        </span>
      </>
    ) };
  }
  return <BriefTable<Group> label={label} rows={rows} limit={SHOWN} columns={[nameColumn(label, max), ...columns]} extra={extra}
    breakdown={r => items(r).length > 0 && (
      <div>
        <p className="text-[12px] text-muted">{drill} breakdown for {r.label}</p>
        <BriefTable label={drill + ' breakdown'} rows={items(r)} extra={extra}
          columns={[nameColumn(drill, Math.max(size(r).current, size(r).previous)), ...columns]} />
      </div>
    )} />;
}

/* ------------------------------------------------------------------ Ads */
function Ads({ d }: { d: AdsData }) {
  const c = d.currency;
  const observed = (value: number) => d.partial && !value ? null : value;
  const unit = (of: Pair | null, key: keyof Pair) => (of && !d.partial ? ratio(d.spend[key], of[key]) : null);
  const perLead = (r: AdNumbers, key: keyof Pair) => d.partial ? null : ratio(r.spend[key],r.leads[key]);
  return (
    <>
      {d.partial && <Notice tone="warn">Meta has not synced this entire period. These are the figures received so far. Cost comparisons will appear once the data is complete.</Notice>}
      <Tiles>
        <Tile label="Meta spend" now={observed(d.spend.current)} before={d.partial ? null : d.spend.previous} show={(v) => cash(v, c)} />
        <Tile label="Ad leads" now={observed(d.leads.current)} before={d.partial ? null : d.leads.previous} show={whole} better="up" />
        {!d.partial && <Tile label="Cost per lead" now={unit(d.leads, 'current')} before={unit(d.leads, 'previous')} show={(v) => cash(v, c)} better="down" />}
        {!d.partial && <Tile label="Spend per booking" now={unit(d.bookings, 'current')} before={unit(d.bookings, 'previous')} show={(v) => cash(v, c)} better="down" />}
      </Tiles>
      <p className="mt-2 text-[12px] leading-relaxed text-muted">Each campaign uses its applicable lead count from messages, website leads or forms. Spend per booking uses all non-cancelled bookings, including those without ad attribution.</p>
      <h5 className="mt-5 text-[13.5px] font-medium">Campaigns</h5>
      <Rows label="Campaign" drill="Ad" empty="No spend or leads in either period."
        rows={d.campaigns} size={(r: AdNumbers & { label: string }) => r.spend} items={r => r.ads}
        columns={[
          { name: 'Spend', numeric: true, value: r => observed(r.spend.current), show: r => cash(observed(r.spend.current), c) },
          { name: 'Leads', numeric: true, value: r => observed(r.leads.current), show: r => whole(observed(r.leads.current)) },
          { name: 'Per lead', numeric: true, value: r => perLead(r,'current'), show: r => cash(perLead(r,'current'), c) },
        ]}
        extra={r => [
          { name: 'Previous spend', value: cash(observed(r.spend.previous), c) },
          { name: 'Previous leads', value: whole(observed(r.leads.previous)) },
          { name: 'Previous cost per lead', value: cash(perLead(r,'previous'), c) },
        ]} />
    </>
  );
}

/* ------------------------------------------------------------------ Response times */
function Responses({ d, timezone }: { d: ResponseData; timezone: string }) {
  const { current: a, previous: b } = d;
  return (
    <>
      <Tiles>
        <Tile label="Median first reply" now={a.medianMinutes} before={b.medianMinutes} show={wait} better="down" />
        <Tile label="Replied within 5 min" now={ratio(a.within5m, a.contacts)} before={ratio(b.within5m, b.contacts)} show={percent} better="up" />
        <Tile label="Replied within 1 hour" now={ratio(a.within1h, a.contacts)} before={ratio(b.within1h, b.contacts)} show={percent} better="up" />
        <Tile label="No reply in 3 days" now={a.contacts - a.reached} before={b.contacts - b.reached} show={whole} better="down" />
      </Tiles>
      <p className="mt-2 text-[12px] leading-relaxed text-muted">Counts the first message or call from a person within 3 days. Automated messages are left out. Contacts from the last days of the period may still get a reply.</p>
      <h5 className="mt-5 text-[13.5px] font-medium">Waited more than an hour</h5>
      {d.delayedTotal === 0 ? <p className="mt-2 text-[13px] text-muted">Nobody waited more than an hour.</p> : (
        <>
          <BriefTable label="Waited more than an hour" rows={d.delayed} limit={SHOWN} columns={[
            { name: 'Contact', value: r => r.contact, cell: r => <span className="font-mono text-xs">{r.contact}</span> },
            { name: 'Arrived', value: r => Date.parse(r.createdAt), show: r => inZone(r.createdAt, timezone) },
            { name: 'First reply', numeric: true, value: r => r.minutes, show: r => r.minutes === null ? 'No reply' : wait(r.minutes) },
          ]} extra={r => [
            { name: 'Time zone', value: timezone },
            { name: 'Arrival timestamp', value: r.createdAt },
            { name: 'Minutes to reply', value: r.minutes === null ? 'No reply' : count(r.minutes) },
          ]} />
          {d.delayedTotal > d.delayed.length && <p className="mt-1.5 text-[12px] text-muted">The {d.delayed.length} longest waits of {count(d.delayedTotal)} are saved.</p>}
        </>
      )}
    </>
  );
}
