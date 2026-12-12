'use client';
import { useId, useState, type ReactNode } from 'react';
import { Button, cx, Disclosure, Notice, Segmented } from '../ui';
import { Icon } from '../icons';
import type { AdNumbers, AdsData, BookingsData, BriefReport, Pair, ResponseData, Section, Unavailable } from './api';
import { cash, count, inZone, range, ratio, shortDay, wait, weekDay } from './format';

/** One saved copy. Laid out with container queries, so it fits the page and a chat side pane. */
export function ReportView({ report, timezone }: { report: BriefReport; timezone: string }) {
  const c = report.content;
  if (!c) return null;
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
        <p>Data through {shortDay(period.to)}. Days are counted in UTC. Bookings are appointments created in the period and not cancelled when this copy was made.</p>
        <p className="mt-1 flex items-start gap-1.5"><Icon name="lock" size={12} className="mt-[3px] shrink-0" />Only you can open this copy. What it shows follows your current access.</p>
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
      <div className="mt-1"><Change now={now} before={before} better={better} text={`from ${show(before)}`} /></div>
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
      <DailyChart rows={d.byDay} days={days} />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <h5 className="text-[13.5px] font-medium">What was booked</h5>
        <Segmented size="sm" label="Group bookings by" value={by} onChange={setBy} options={[{ id: 'service', label: 'By service' }, { id: 'source', label: 'By lead source' }]} />
      </div>
      <Rows key={by} empty="No bookings in either period." columns={['Bookings', 'Before']}
        rows={(by === 'service' ? d.byService : d.bySource).map((r) => ({
          label: r.label, size: r, cells: [count(r.current), count(r.previous)],
          items: r.items.map((i) => ({ label: i.label, size: i, cells: [count(i.current), count(i.previous)] })),
        }))}
        drill={by === 'service' ? 'Lead sources' : 'Services'} />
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
          <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-[2px] bg-faint" />{days} days before</span>
        </span>
      </figcaption>
      <p aria-live="polite" className="tabular mt-1 min-h-[18px] text-[12px] text-muted">
        {active ? <>{weekDay(active.date)}: <b className="font-medium text-fg">{count(active.bookings)}</b>. {weekDay(active.previousDate)}: <b className="font-medium text-fg">{count(active.previousBookings)}</b>.</> : 'Point at a day for its numbers.'}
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
        <table className="tabular w-full text-[12.5px]">
          <thead><tr className="border-b border-line text-left text-muted"><th className="py-1.5 font-medium">Day</th><th className="text-right font-medium">Bookings</th><th className="text-right font-medium">Compared with</th><th className="text-right font-medium">Bookings</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.date} className="border-b border-line"><td className="py-1.5">{weekDay(r.date)}</td><td className="text-right">{count(r.bookings)}</td><td className="text-right text-muted">{weekDay(r.previousDate)}</td><td className="text-right text-muted">{count(r.previousBookings)}</td></tr>)}</tbody>
        </table>
      </Disclosure>
    </figure>
  );
}

/* ------------------------------------------------------------------ Rows with a drill-down */
interface RowData { label: string; size: Pair; cells: string[]; items?: RowData[] }
const SHOWN = 5;

/** A ranked list. The bar shows this period; the thin mark shows the period before. Opening a row shows what it is made of. */
function Rows({ rows, columns, drill, empty }: { rows: RowData[]; columns: string[]; drill: string; empty: string }) {
  const id = useId();
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  if (!rows.length) return <p className="mt-3 text-[13px] text-muted">{empty}</p>;
  const max = Math.max(...rows.flatMap((r) => [r.size.current, r.size.previous]), 0);
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <div className="mt-2">
      <div className="flex gap-3 border-b border-line py-1.5 pl-6 text-[12px] text-faint">
        <span className="flex-1" />{columns.map((c) => <span key={c} className="w-[64px] shrink-0 text-right @md:w-[84px]">{c}</span>)}
      </div>
      <ul>
        {shown.map((r, i) => (
          <li key={`${r.label}-${i}`} className="border-b border-line">
            <button type="button" aria-expanded={open === i} aria-controls={`${id}-${i}`} onClick={() => setOpen(open === i ? null : i)}
              className="focus-ring-inset flex w-full items-center gap-2 rounded-md py-2 text-left hover:bg-hover">
              <Icon name="chevron" size={13} className={cx('ml-0.5 shrink-0 text-faint transition-transform', open === i && 'rotate-90')} />
              <RowBody r={r} max={max} />
            </button>
            {open === i && (
              <div id={`${id}-${i}`} className="fade-in mb-2 ml-6 rounded-xl bg-sunken/70 px-3 py-2">
                <p className="text-[12px] text-muted">{drill} in {r.label}</p>
                <ul>{r.items?.map((x, j) => <li key={`${x.label}-${j}`} className="flex items-center py-1.5"><RowBody r={x} max={Math.max(r.size.current, r.size.previous)} small /></li>)}</ul>
              </div>
            )}
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => { setAll(!all); setOpen(null); }}>{all ? 'Show fewer' : `Show all ${rows.length}`}</Button>}
    </div>
  );
}
function RowBody({ r, max, small }: { r: RowData; max: number; small?: boolean }) {
  const w = (v: number) => `${max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0}%`;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span className="min-w-0 flex-1">
        <span className={cx('block break-words leading-snug', small ? 'text-[12.5px]' : 'text-[13.5px]')}>{r.label}</span>
        <span aria-hidden="true" className="relative mt-1 block h-[6px] w-full">
          <span className="absolute inset-y-0 left-0 rounded-r-[4px] bg-accent" style={{ width: w(r.size.current) }} />
          {r.size.previous > 0 && <span className="absolute -inset-y-[2px] w-[2px] -translate-x-full bg-fg/55" style={{ left: w(r.size.previous) }} />}
        </span>
      </span>
      {r.cells.map((c, i) => <span key={i} className={cx('tabular w-[64px] shrink-0 text-right @md:w-[84px]', small ? 'text-[12.5px]' : 'text-[13px]', i > 0 && 'text-muted')}>{c}</span>)}
    </span>
  );
}

/* ------------------------------------------------------------------ Ads */
function Ads({ d }: { d: AdsData }) {
  const c = d.currency;
  const cell = (r: AdNumbers) => [cash(r.spend.current, c), count(r.leads.current), cash(ratio(r.spend.current, r.leads.current), c)];
  const row = (r: AdNumbers & { label: string }): RowData => ({ label: r.label, size: r.spend, cells: cell(r) });
  const unit = (of: Pair | null, key: keyof Pair) => (of ? ratio(d.spend[key], of[key]) : null);
  return (
    <>
      <Tiles>
        <Tile label="Meta spend" now={d.spend.current} before={d.spend.previous} show={(v) => cash(v, c)} />
        <Tile label="Ad leads" now={d.leads.current} before={d.leads.previous} show={whole} better="up" />
        <Tile label="Cost per lead" now={unit(d.leads, 'current')} before={unit(d.leads, 'previous')} show={(v) => cash(v, c)} better="down" />
        <Tile label="Spend per booking" now={unit(d.bookings, 'current')} before={unit(d.bookings, 'previous')} show={(v) => cash(v, c)} better="down" />
      </Tiles>
      <p className="mt-2 text-[12px] leading-relaxed text-muted">Ad leads are form leads plus message conversations, as Meta reports them. Spend per booking divides by every booking, whether or not an ad brought it.</p>
      <h5 className="mt-5 text-[13.5px] font-medium">Campaigns</h5>
      <Rows rows={d.campaigns.map((x) => ({ ...row(x), items: x.ads.map(row) }))} columns={['Spend', 'Leads', 'Per lead']} drill="Ads" empty="No spend or leads in either period." />
    </>
  );
}

/* ------------------------------------------------------------------ Response times */
function Responses({ d, timezone }: { d: ResponseData; timezone: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? d.delayed : d.delayed.slice(0, SHOWN);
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
          <table className="tabular mt-1 w-full text-[13px]">
            <thead><tr className="border-b border-line text-left text-[12px] text-faint"><th className="py-1.5 font-normal">Contact</th><th className="font-normal">Arrived</th><th className="text-right font-normal">First reply</th></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.contact + r.createdAt} className="border-b border-line">
                <td className="py-2 font-mono text-[12px]">{r.contact}</td><td className="text-muted">{inZone(r.createdAt, timezone)}</td>
                <td className="text-right">{r.minutes === null ? 'No reply' : wait(r.minutes)}</td>
              </tr>
            ))}</tbody>
          </table>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
            {d.delayed.length > SHOWN && <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${d.delayed.length}`}</Button>}
            {d.delayedTotal > d.delayed.length && <span>The {d.delayed.length} longest waits of {count(d.delayedTotal)} are saved.</span>}
          </div>
        </>
      )}
    </>
  );
}
