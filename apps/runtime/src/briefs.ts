// Recurring client briefs. A schedule belongs to one recipient and one client. Every run reads koup_data.* as that recipient,
// scoped to that client, and saves a bounded private copy. Nothing is sent anywhere: "delivery" is a saved report in Koup Agents.
//
// Access is checked when a schedule is saved, when a run starts, again before a copy is stored, and every time a copy is opened.
import { z } from 'zod';
import type { Dashboard, User } from '@koup-agents/contracts';
import type { Ctx } from './api/http.ts';
import type { Route } from './api/router.ts';
import { audit } from './audit.ts';
import { availableSources } from './connections.ts';
import { db, withActingUser, metaReportScope, metaSpendCurrency, MetaSpendError, type Q, type Tx } from './db.ts';
import { isKillSwitchOn, getDataAsOf } from './settings.ts';
import { conflict, DENY_CLIENT, forbidden, HttpError, iso, isoReq, isUuid, log, notFound, type Row } from './util.ts';

// ---- Scheduling (pure) -----------------------------------------------------------------------------------------------

export type BriefDays = 'daily' | 'weekdays' | 'monday';
export interface Schedule { days: BriefDays; time: string; timezone: string }

const DAY = 86_400_000;
export const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Region/City names and UTC only. Intl also accepts offsets and abbreviations, which do not follow daylight saving. */
export function isTimeZone(tz: string): boolean {
  if (tz !== 'UTC' && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

const wallFormats = new Map<string, Intl.DateTimeFormat>();
/** The wall clock of an instant in a zone, expressed as if it were UTC. */
function wallMs(tz: string, at: number): number {
  let f = wallFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    if (wallFormats.size > 200) wallFormats.clear();
    wallFormats.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}

/** The instant of a local time. A repeated time (clocks go back) uses the first one; a skipped time moves forward by the gap. */
export function zonedInstant(date: string, time: string, tz: string): number {
  const local = Date.parse(`${date}T${time}:00Z`);
  const candidates = [local - DAY, local + DAY].map((near) => local - (wallMs(tz, near) - near));
  const exact = candidates.filter((t) => wallMs(tz, t) === local);
  return exact.length ? Math.min(...exact) : Math.max(...candidates);
}

const runsOn = (days: BriefDays, date: string): boolean => {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return days === 'daily' || (days === 'monday' ? weekday === 1 : weekday >= 1 && weekday <= 5);
};

/** First slot strictly after `after`. */
export function nextRun(s: Schedule, after: Date): Date {
  const today = new Date(wallMs(s.timezone, after.getTime())).toISOString().slice(0, 10);
  for (let i = 0; i <= 14; i++) {
    const date = addDays(today, i);
    if (!runsOn(s.days, date)) continue;
    const at = zonedInstant(date, s.time, s.timezone);
    if (at > after.getTime()) return new Date(at);
  }
  throw new Error('No upcoming run for this schedule.');
}

// ---- Report content --------------------------------------------------------------------------------------------------

export interface Pair { current: number; previous: number }
export interface Period { from: string; to: string; previousFrom: string; previousTo: string; days: number }
export type Unavailable = { state: 'unavailable'; reason: 'access' | 'off' | 'source' | 'error'; message: string };
export type Section<T> = ({ state: 'ready' } & T) | Unavailable;
export interface Breakdown extends Pair { label: string; items: (Pair & { label: string })[] }
export interface BookingsData {
  pricing?: { amountCents:Pair; priced:Pair };
  bookings: Pair; contacts: Pair; cancelled: Pair;
  byService: Breakdown[];
  bySource: Breakdown[];
  byDay: { date: string; bookings: number; previousDate: string; previousBookings: number }[];
}
export interface AdNumbers { spend: Pair; leads: Pair }
export interface AdsData extends AdNumbers {
  partial?: boolean;
  currency: string | null;
  /** All bookings of the client in each period, the denominator of spend per booking. Null when bookings are not complete. */
  bookings: Pair | null;
  campaigns: (AdNumbers & { label: string; ads: (AdNumbers & { label: string })[] })[];
}
export interface ReplyStats { contacts: number; reached: number; within5m: number; within1h: number; medianMinutes: number | null }
export interface ResponseData {
  current: ReplyStats; previous: ReplyStats;
  /** Contacts with no reply from a person within an hour, longest wait first. */
  delayed: { contact: string; createdAt: string; minutes: number | null }[];
  delayedTotal: number;
}
export interface BriefContent {
  version: 1;
  clientName: string;
  period: Period;
  headline: string;
  /** True when the newest data is the same as in the previous saved copy. */
  unchangedData: boolean;
  bookings: Section<BookingsData>;
  ads: Section<AdsData>;
  response: Section<ResponseData>;
}

export function periodFor(dataAsOf: string, days: number): Period {
  const from = addDays(dataAsOf, 1 - days);
  return { from, to: dataAsOf, previousFrom: addDays(from, -days), previousTo: addDays(from, -1), days };
}

const n = (v: unknown): number => Number(v ?? 0) || 0;
const cents = (v: number): number => Math.round(v * 100) / 100;
/** Labels come from source text. Remove contact details and keep them short. */
export function label(v: unknown, empty: string): string {
  const text = String(v ?? '').replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]').replace(/\+?\d[\d\s().-]{7,}\d/g, '[number]').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 90) : empty;
}
const sum = (rows: Pair[]): Pair => rows.reduce((t, r) => ({ current: t.current + r.current, previous: t.previous + r.previous }), { current: 0, previous: 0 });

const TOP_GROUPS = 10, TOP_ITEMS = 6, MAX_ROWS = 20_000, MAX_DELAYED = 25;

/** Largest groups first. The remainder is added up, never dropped, so the rows always equal the total. */
export function topPairs<T extends Pair & { label: string }>(rows: T[], max: number, rest: (tail: T[]) => T): T[] {
  const sorted = [...rows].sort((a, b) => b.current - a.current || b.previous - a.previous || a.label.localeCompare(b.label));
  return sorted.length <= max ? sorted : [...sorted.slice(0, max - 1), rest(sorted.slice(max - 1))];
}

export interface BookingRow { day: string; service: string | null; source: string | null; cancelled: boolean; count: number; priced?:number; amountCents?:number }

function breakdown(rows: BookingRow[], period: Period, group: (r: BookingRow) => string, item: (r: BookingRow) => string): Breakdown[] {
  const groups = new Map<string, Map<string, Pair>>();
  for (const r of rows) {
    const g = groups.get(group(r)) ?? new Map<string, Pair>();
    const p = g.get(item(r)) ?? { current: 0, previous: 0 };
    p[r.day >= period.from ? 'current' : 'previous'] += r.count;
    g.set(item(r), p); groups.set(group(r), g);
  }
  const all = [...groups].map(([name, items]): Breakdown => ({
    label: name, ...sum([...items.values()]),
    items: topPairs([...items].map(([l, p]) => ({ label: l, ...p })), TOP_ITEMS, (tail) => ({ label: `${tail.length} more`, ...sum(tail) })),
  }));
  return topPairs(all, TOP_GROUPS, (tail) => ({
    label: `${tail.length} more`, ...sum(tail),
    items: topPairs(tail.map((t) => ({ label: t.label, current: t.current, previous: t.previous })), TOP_ITEMS, (x) => ({ label: `${x.length} more`, ...sum(x) })),
  }));
}

export function buildBookings(rows: BookingRow[], contacts: Pair, period: Period): BookingsData {
  const pair = (list: BookingRow[], field:'count'|'priced'|'amountCents'='count'): Pair => ({
    current: list.filter((r) => r.day >= period.from).reduce((t, r) => t + (r[field] ?? 0), 0),
    previous: list.filter((r) => r.day < period.from).reduce((t, r) => t + (r[field] ?? 0), 0),
  });
  const kept = rows.filter((r) => !r.cancelled);
  const perDay = new Map<string, number>();
  for (const r of kept) perDay.set(r.day, (perDay.get(r.day) ?? 0) + r.count);
  const service = (r: BookingRow) => label(r.service, 'No service recorded');
  const source = (r: BookingRow) => label(r.source, 'No source recorded');
  return {
    bookings: pair(kept), contacts, cancelled: pair(rows.filter((r) => r.cancelled)),
    pricing: {amountCents:pair(kept,'amountCents'),priced:pair(kept,'priced')},
    byService: breakdown(kept, period, service, source),
    bySource: breakdown(kept, period, source, service),
    byDay: Array.from({ length: period.days }, (_, i) => {
      const date = addDays(period.from, i), previousDate = addDays(period.previousFrom, i);
      return { date, bookings: perDay.get(date) ?? 0, previousDate, previousBookings: perDay.get(previousDate) ?? 0 };
    }),
  };
}

export interface AdRow { campaignId: string; campaign: string | null; adId: string; ad: string | null; current: boolean; spend: number; leads: number }

export function buildAds(rows: AdRow[], currency: string | null, bookings: Pair | null): AdsData {
  const zero = (): AdNumbers => ({ spend: { current: 0, previous: 0 }, leads: { current: 0, previous: 0 } });
  const add = (t: AdNumbers, r: AdNumbers) => {
    for (const k of ['spend', 'leads'] as const) { t[k].current = cents(t[k].current + r[k].current); t[k].previous = cents(t[k].previous + r[k].previous); }
    return t;
  };
  const top = <T extends AdNumbers & { label: string }>(list: T[], max: number, rest: (tail: T[]) => T): T[] => {
    const sorted = [...list].sort((a, b) => b.spend.current - a.spend.current || b.spend.previous - a.spend.previous || a.label.localeCompare(b.label));
    return sorted.length <= max ? sorted : [...sorted.slice(0, max - 1), rest(sorted.slice(max - 1))];
  };
  const plain = (l: string, list: AdNumbers[]) => ({ label: l, ...list.reduce(add, zero()) });

  const campaigns = new Map<string, { label: string; ads: Map<string, AdNumbers & { label: string }> }>();
  for (const r of rows) {
    const c = campaigns.get(r.campaignId) ?? { label: label(r.campaign, 'Unnamed campaign'), ads: new Map() };
    const a = c.ads.get(r.adId) ?? { label: label(r.ad, 'Unnamed ad'), ...zero() };
    const side = r.current ? 'current' : 'previous';
    a.spend[side] = cents(a.spend[side] + r.spend); a.leads[side] += r.leads;
    c.ads.set(r.adId, a); campaigns.set(r.campaignId, c);
  }
  const all = [...campaigns.values()].map((c) => {
    const ads = [...c.ads.values()];
    return { ...plain(c.label, ads), ads: top(ads, TOP_ITEMS, (tail) => plain(`${tail.length} more ads`, tail)) };
  });
  return {
    ...all.reduce<AdNumbers>(add, zero()), currency, bookings,
    campaigns: top(all, TOP_GROUPS, (tail) => ({
      ...plain(`${tail.length} more campaigns`, tail),
      ads: top(tail.map((c) => plain(c.label, [c])), TOP_ITEMS, (x) => plain(`${x.length} more campaigns`, x)),
    })),
  };
}

const plural = (count: number, one: string) => `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`;
/** Uses bookings only, so a headline never reveals ad or sales numbers. */
export function headline(b: Section<BookingsData>, days: number): string {
  if (b.state !== 'ready') return 'Bookings are not available for this period.';
  const { current, previous } = b.bookings, diff = current - previous;
  const first = `${plural(current, 'booking')} in ${plural(days, 'day')}, ${diff === 0 ? 'the same as' : `${Math.abs(diff).toLocaleString('en-US')} ${diff > 0 ? 'more' : 'fewer'} than`} the ${days === 1 ? 'day' : days+' days'} before.`;
  const movers = b.byService.filter((s) => !/^\d+ more$/.test(s.label) && s.label !== 'No service recorded')
    .map((s) => ({ label: s.label, diff: s.current - s.previous })).filter((s) => diff !== 0 && Math.sign(s.diff) === Math.sign(diff))
    .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
  const m = movers[0];
  return m ? `${first} ${m.label} ${m.diff > 0 ? 'rose' : 'fell'} the most, by ${Math.abs(m.diff)}.` : first;
}

const HIDDEN: Record<'ads' | 'response', Unavailable> = {
  ads: { state: 'unavailable', reason: 'access', message: 'Ad spend needs access to the Meta Manager.' },
  response: { state: 'unavailable', reason: 'access', message: 'Response times need access to the Sales Manager.' },
};
const SOURCE_OFF = {
  bookings: 'GoHighLevel is not fully connected for this client, so bookings cannot be counted.',
  ads: 'Meta Ads is not fully connected for this client, so spend cannot be added up.',
  response: 'GoHighLevel is not fully connected for this client, so response times cannot be measured.',
};

export interface Sight { meta: boolean; sales: boolean; sources: { meta: boolean; ghl: boolean } }

/** What a saved copy may show right now. Numbers the viewer can no longer read are removed on the server. */
export function redact(content: BriefContent, s: Sight): BriefContent {
  const off = (message: string): Unavailable => ({ state: 'unavailable', reason: 'source', message });
  const out = { ...content };
  if (!s.sources.ghl) {
    out.bookings = off(SOURCE_OFF.bookings);
    out.response = off(SOURCE_OFF.response);
    out.headline = headline(out.bookings, content.period.days);
    if (out.ads.state === 'ready') out.ads = { ...out.ads, bookings: null };
  }
  if (!s.sources.meta) out.ads = off(SOURCE_OFF.ads);
  if (!s.meta) out.ads = HIDDEN.ads;
  if (!s.sales) out.response = HIDDEN.response;
  return out;
}

// ---- Scoped reads ----------------------------------------------------------------------------------------------------

/** Full set or nothing: a truncated read would produce wrong totals. */
function whole<T extends Row>(rows: readonly T[]): readonly T[] {
  if (rows.length > MAX_ROWS) throw new Error('Too many source rows for one brief.');
  return rows;
}
const inCurrent = (from: string, day: string) => day >= from;

async function readBookings(tx: Tx, clientId: string, p: Period): Promise<BookingsData> {
  // Bookings: appointments by created date (UTC), not deleted, not cancelled. The same rule as the agents' client report.
  const rows = whole(await tx`
    select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, analytics_category as service, analytics_lead_source as source,
           status = 'cancelled' as cancelled, count(*) as count, count(booking_value_cents) as priced,
           coalesce(sum(booking_value_cents),0) as amount_cents
    from koup_data.appointments
    where client_id = ${clientId} and created_at >= ${`${p.previousFrom}T00:00:00Z`}::timestamptz
      and created_at < ${`${addDays(p.to, 1)}T00:00:00Z`}::timestamptz and not coalesce(deleted, false)
    group by 1, 2, 3, 4 limit ${MAX_ROWS + 1}`);
  const contacts = await tx`
    select created_at >= ${`${p.from}T00:00:00Z`}::timestamptz as current, count(*) as count from koup_data.contacts
    where client_id = ${clientId} and created_at >= ${`${p.previousFrom}T00:00:00Z`}::timestamptz
      and created_at < ${`${addDays(p.to, 1)}T00:00:00Z`}::timestamptz group by 1`;
  return buildBookings(
    rows.map((r) => ({ day: r.day, service: r.service, source: r.source, cancelled: r.cancelled === true,
      count: n(r.count), priced:n(r.priced), amountCents:n(r.amount_cents) })),
    { current: n(contacts.find((r) => r.current)?.count), previous: n(contacts.find((r) => !r.current)?.count) }, p);
}

export async function readAds(tx: Tx, clientId: string, p: Period, bookings: Pair | null): Promise<Section<AdsData>> {
  const scope = await metaReportScope(tx,clientId,p.to);
  if (!scope?.sources.visibleMetaAccounts) return {state:'unavailable',reason:'source',message:'No Meta spend connection is available.'};
  const rows = whole(await tx`
    with camp as materialized (
      select c.id, c.name, c.source_account_id from koup_data.campaigns c join koup_data.meta_spend_accounts s on s.id = c.source_account_id
      where c.client_id = ${clientId} and s.client_id = ${clientId}),
    perf as materialized (
      select campaign_id, ad_id, upper(btrim(currency)) as currency, date >= ${p.from}::date as current, source_account_id,
             sum(coalesce(spend, 0)) as spend, sum(reported_leads) as leads, bool_or(spend<>0) as paid
      from koup_data.ad_daily where client_id = ${clientId} and date between ${p.previousFrom}::date and ${p.to}::date group by 1, 2, 3, 4, 5),
    ad as materialized (select id, name from koup_data.ads where client_id = ${clientId})
    select perf.*, camp.name as campaign, ad.name as ad
    from perf join camp on camp.id = perf.campaign_id and camp.source_account_id = perf.source_account_id
    left join ad on ad.id = perf.ad_id
    where perf.paid or perf.leads <> 0 limit ${MAX_ROWS + 1}`);
  const partial = !scope.sources.metaComplete;
  if (partial && !rows.length) return {state:'unavailable',reason:'source',message:'Meta has not synced the full period. No activity is available yet.'};
  const currencies = [...new Set(rows.filter(r=>r.paid).map(r=>r.currency as string | null))];
  let currency: string;
  try { currency = metaSpendCurrency(currencies,scope.currency); }
  catch (error) {
    if (error instanceof MetaSpendError) return {state:'unavailable',reason:'source',message:error.message};
    throw error;
  }
  return { state: 'ready', partial, ...buildAds(rows.map((r) => ({
    campaignId: r.campaign_id, campaign: r.campaign, adId: r.ad_id, ad: r.ad, current: r.current === true, spend: n(r.spend), leads: n(r.leads),
  })), currency, bookings) };
}

async function readResponse(tx: Tx, clientId: string, p: Period): Promise<ResponseData> {
  // Both sides are fetched once (materialized): joining the two foreign-table views directly took 45 s on the real copy.
  // A reply counts when a person (not a workflow) wrote or called within 3 days of the contact, the same window for both periods.
  const rows = whole(await tx`
    with ct as materialized (
      select contact_key, min(created_at) as created_at from koup_data.contacts
      where client_id = ${clientId} and created_at >= ${`${p.previousFrom}T00:00:00Z`}::timestamptz
        and created_at < ${`${addDays(p.to, 1)}T00:00:00Z`}::timestamptz group by 1),
    outb as materialized (
      select contact_key, date_added from koup_data.messages
      where client_id = ${clientId} and direction = 'outbound' and coalesce(source, '') <> 'workflow'
        and date_added >= ${`${p.previousFrom}T00:00:00Z`}::timestamptz and date_added < ${`${addDays(p.to, 4)}T00:00:00Z`}::timestamptz)
    select left(ct.contact_key, 8) as contact, ct.created_at,
           extract(epoch from min(o.date_added) - ct.created_at) / 60 as minutes
    from ct left join outb o on o.contact_key = ct.contact_key and o.date_added >= ct.created_at and o.date_added < ct.created_at + interval '3 days'
    group by ct.contact_key, ct.created_at limit ${MAX_ROWS + 1}`);
  return buildResponse(rows.map((r) => ({ contact: r.contact, createdAt: isoReq(r.created_at), minutes: r.minutes === null ? null : Number(r.minutes) })), p);
}

export function buildResponse(rows: { contact: string; createdAt: string; minutes: number | null }[], p: Period): ResponseData {
  const stats = (list: typeof rows): ReplyStats => {
    const waits = list.flatMap((r) => (r.minutes === null ? [] : [r.minutes])).sort((a, b) => a - b);
    const mid = waits.length / 2;
    const median = !waits.length ? null : waits.length % 2 ? waits[Math.floor(mid)]! : (waits[mid - 1]! + waits[mid]!) / 2;
    return { contacts: list.length, reached: waits.length, within5m: waits.filter((m) => m <= 5).length, within1h: waits.filter((m) => m <= 60).length,
      medianMinutes: median === null ? null : Math.round(median * 10) / 10 };
  };
  const current = rows.filter((r) => inCurrent(p.from, r.createdAt.slice(0, 10)));
  // "No reply" sorts first, oldest contact first; then the slowest replies.
  const delayed = current.filter((r) => r.minutes === null || r.minutes > 60)
    .sort((a, b) => (a.minutes === null ? (b.minutes === null ? a.createdAt.localeCompare(b.createdAt) : -1) : b.minutes === null ? 1 : b.minutes - a.minutes));
  return {
    current: stats(current), previous: stats(rows.filter((r) => !inCurrent(p.from, r.createdAt.slice(0, 10)))),
    delayed: delayed.slice(0, MAX_DELAYED).map((r) => ({ ...r, minutes: r.minutes === null ? null : Math.round(r.minutes) })), delayedTotal: delayed.length,
  };
}

// ---- Access ----------------------------------------------------------------------------------------------------------

interface Access { ok: boolean; client: boolean; analyst: boolean; meta: boolean; sales: boolean }

/** Current grants. `report` is the tool each specialist uses to read these numbers, so a disabled tool also counts as no access. */
export async function briefAccess(q: Q, userId: string, clientId: string): Promise<Access> {
  const [r] = await q`
    select u.active and u.role <> 'system' as person,
           exists (select from app.user_client_access a where a.user_id = u.id and a.client_id = ${clientId}) as client,
           app_private.tool_allowed(u.id, 'account_analyst', 'report') as analyst,
           app_private.tool_allowed(u.id, 'meta_manager', 'report') as meta,
           app_private.tool_allowed(u.id, 'sales_manager', 'report') as sales
    from app.app_user u where u.id = ${userId}`;
  const a = { client: r?.person === true && r.client === true, analyst: r?.person === true && r.analyst === true, meta: r?.meta === true, sales: r?.sales === true };
  return { ...a, ok: a.client && a.analyst };
}

async function pauseForAccess(q: Q, briefId: string): Promise<void> {
  const [b] = await q`update app.brief set status = 'paused', pause_reason = 'access', next_run_at = null, updated_by_user_id = null, updated_at = now()
                      where id = ${briefId} and status = 'active' returning user_id, client_id`;
  if (b) await audit(q, { actorKind: 'system', action: 'brief_pause', targetType: 'brief', targetId: briefId, clientId: b.client_id, outcome: 'info', details: { reason: 'access', recipient: b.user_id } });
}

/** Call after any change to people, client access or specialist access. Pauses schedules whose recipient lost access; never resumes one. */
export async function recheckBriefs(): Promise<void> {
  const rows = await db()`
    select b.id from app.brief b join app.app_user u on u.id = b.user_id
    where b.status = 'active' and not (u.active and u.role <> 'system'
      and exists (select from app.user_client_access a where a.user_id = b.user_id and a.client_id = b.client_id)
      and app_private.tool_allowed(b.user_id, 'account_analyst', 'report'))`;
  for (const r of rows) await pauseForAccess(db(), r.id);
}

// ---- Runs ------------------------------------------------------------------------------------------------------------

const STALE_MINUTES = 15, KEEP_REPORTS = 60, MAX_PER_TICK = 20, MAX_RUNNING_PER_USER = 3;
const KILLED = 'Stopped by the kill switch.';
const NO_ACCESS = 'Paused because the recipient no longer has access.';

class RunStopped extends Error {}

async function failRun(q: Q, reportId: string, message: string): Promise<void> {
  await q`update app.brief_report set status = 'failed', error = ${message}, finished_at = now() where id = ${reportId} and status = 'running'`;
}

async function failStale(q: Q): Promise<void> {
  await q`update app.brief_report set status = 'failed', error = 'The run was interrupted.', finished_at = now()
          where status = 'running' and started_at < now() - make_interval(mins => ${STALE_MINUTES})`;
}

async function buildContent(b: Row, access: Access, previousTo: string | null): Promise<BriefContent> {
  const userId = b.user_id as string, clientId = b.client_id as string;
  const read = <T>(fn: (tx: Tx) => Promise<T>) => withActingUser(userId, [clientId], fn);
  const sources = await availableSources(db(), clientId);
  const period = periodFor((await getDataAsOf(db())) ?? addDays(new Date().toISOString().slice(0, 10), -1), n(b.period_days));

  const [client] = await read((tx) => tx`select name from koup_data.clients where client_id = ${clientId}`);
  if (!client) throw new RunStopped(NO_ACCESS);

  // Optional evidence is read in its own transaction: if it fails, the booking report is still saved and says what is missing.
  const optional = async <T>(key: 'ads' | 'response', wanted: boolean, allowed: boolean, connected: boolean, fn: (tx: Tx) => Promise<Section<T>>): Promise<Section<T>> => {
    if (!wanted) return { state: 'unavailable', reason: 'off', message: 'Not included in this brief.' };
    if (!allowed) return HIDDEN[key];
    if (!connected) return { state: 'unavailable', reason: 'source', message: SOURCE_OFF[key] };
    try { return await read(fn); } catch (e) {
      log('briefs', `${key} evidence failed`, { briefId: b.id, error: (e as Error).message });
      return { state: 'unavailable', reason: 'error', message: 'This part could not be read for this run.' };
    }
  };

  const bookings: Section<BookingsData> = sources.ghl
    ? { state: 'ready', ...await read((tx) => readBookings(tx, clientId, period)) }
    : { state: 'unavailable', reason: 'source', message: SOURCE_OFF.bookings };
  const ads = await optional<AdsData>('ads', b.include_meta, access.meta, sources.meta,
    (tx) => readAds(tx, clientId, period, bookings.state === 'ready' ? bookings.bookings : null));
  const response = await optional<ResponseData>('response', b.include_sales, access.sales, sources.ghl,
    async (tx) => ({ state: 'ready', ...await readResponse(tx, clientId, period) }));
  return { version: 1, clientName: client.name, period, headline: headline(bookings, period.days), unchangedData: previousTo === period.to, bookings, ads, response };
}

/** Same metrics as a scheduled brief, computed as the reader. Never open the creator's saved copy. */
export async function dashboardContent(layout: Dashboard, userId: string) {
  const q = db();
  const access = await briefAccess(q, userId, layout.clientId);
  if (!access.ok) throw notFound();
  const { focus, clientId } = layout;
  const content = await buildContent({
    id: layout.id, user_id: userId, client_id: clientId, period_days: layout.period,
    include_meta: focus === 'overview' || focus === 'ads', include_sales: focus === 'overview' || focus === 'sales',
  }, access, null);
  const now = await briefAccess(q, userId, clientId);
  if (!now.ok) throw notFound();
  const safe = redact(content, { ...now, sources: await availableSources(q, clientId) });
  const hidden = {state:'unavailable', reason:'off', message:'Outside this view.'} as const;
  if (focus === 'ads' || focus === 'sales') {
    safe.bookings = hidden;
    safe.headline = focus === 'ads' ? 'Campaign performance' : 'Sales follow-up';
  }
  if (focus !== 'overview' && focus !== 'ads') safe.ads = hidden;
  if (focus !== 'overview' && focus !== 'sales') safe.response = hidden;
  return safe;
}

/** Runs one claimed report as its recipient. Never throws: the outcome is stored on the report. */
async function executeRun(reportId: string): Promise<void> {
  const q = db();
  try {
    const [b] = await q`select b.* from app.brief b join app.brief_report r on r.brief_id = b.id where r.id = ${reportId} and r.status = 'running'`;
    if (!b) return;
    if (await isKillSwitchOn(q)) throw new RunStopped(KILLED);
    const access = await briefAccess(q, b.user_id, b.client_id);
    if (!access.ok) { await pauseForAccess(q, b.id); throw new RunStopped(NO_ACCESS); }
    const [last] = await q`select content->'period'->>'to' as "to", (content->'period'->>'days')::int as days from app.brief_report
                           where brief_id = ${b.id} and status = 'ready' order by started_at desc limit 1`;
    const content = await buildContent(b, access, last && n(last.days) === n(b.period_days) ? last.to : null);

    // Grants or the kill switch may have changed while the queries ran.
    if (await isKillSwitchOn(q)) throw new RunStopped(KILLED);
    const now = await briefAccess(q, b.user_id, b.client_id);
    if (!now.ok) { await pauseForAccess(q, b.id); throw new RunStopped(NO_ACCESS); }
    const safe = redact(content, { meta: now.meta, sales: now.sales, sources: await availableSources(q, b.client_id) });
    // Keep the original reason when a part was switched off for this brief.
    if (!b.include_meta) safe.ads = content.ads;
    if (!b.include_sales) safe.response = content.response;
    await q`update app.brief_report set status = 'ready', content = ${q.json(safe as never)}, finished_at = now() where id = ${reportId} and status = 'running'`;
    await q`delete from app.brief_report where brief_id = ${b.id} and status <> 'running'
            and id not in (select id from app.brief_report where brief_id = ${b.id} order by started_at desc limit ${KEEP_REPORTS})`;
  } catch (e) {
    if (!(e instanceof RunStopped)) log('briefs', 'run failed', { reportId, error: (e as Error).message });
    await failRun(q, reportId, e instanceof RunStopped ? e.message : 'The report could not be prepared.')
      .catch((err) => log('briefs', 'could not record a failed run', { reportId, error: (err as Error).message }));
  }
}

const scheduleOf = (b: Row): Schedule => ({ days: b.days, time: b.local_time, timezone: b.timezone });

/** Claims the most overdue brief. Slots missed while the runtime was down or the kill switch was on become one catch-up run. */
async function claimDue(): Promise<string | null> {
  return db().begin(async (tx) => {
    const [b] = await tx`
      select * from app.brief b where status = 'active' and next_run_at <= now()
        and not exists (select from app.brief_report r where r.brief_id = b.id and r.status = 'running')
      order by next_run_at limit 1 for update skip locked`;
    if (!b) return null;
    const [r] = await tx`insert into app.brief_report (brief_id, user_id, client_id, trigger, scheduled_for)
                         values (${b.id}, ${b.user_id}, ${b.client_id}, 'schedule', ${b.next_run_at}) on conflict do nothing returning id`;
    await tx`update app.brief set next_run_at = ${nextRun(scheduleOf(b), new Date())} where id = ${b.id}`;
    return (r?.id as string | undefined) ?? '';
  }) as Promise<string | null>;
}

let ticking = false;
/** Runs every due brief, one at a time. Safe to call often and from more than one process. */
export async function tickBriefs(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await failStale(db());
    for (let i = 0; i < MAX_PER_TICK; i++) {
      if (await isKillSwitchOn(db())) return;
      const id = await claimDue();
      if (id === null) return;
      if (id) await executeRun(id);
    }
  } finally { ticking = false; }
}

// ---- API -------------------------------------------------------------------------------------------------------------

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:mm');
const timezone = z.string().max(64).refine(isTimeZone, 'use an IANA time zone such as America/Denver');
const days = z.enum(['daily', 'weekdays', 'monday']);
const periodDays = z.union([z.literal(7), z.literal(14)]);
const createBody = z.object({
  recipientId: z.string().uuid().optional(), clientId: z.string().uuid(), days, time, timezone,
  periodDays: periodDays.default(7), includeMeta: z.boolean().default(true), includeSales: z.boolean().default(true),
}).strict();
const patchBody = z.object({ days, time, timezone, periodDays, includeMeta: z.boolean(), includeSales: z.boolean() }).partial().strict();

const MAX_BRIEFS_PER_USER = 50;
const plainName = (s: string) => s.replace(/\s*\([^)]*\)\s*/g, ' ').trim();

const BRIEF_SQL = (q: Q) => q`
  select b.*, cl.name as client_name, u.display_name as recipient_name,
         u.active and exists (select from app.user_client_access a where a.user_id = b.user_id and a.client_id = b.client_id) as can_client,
         app_private.tool_allowed(b.user_id, 'account_analyst', 'report') as can_analyst,
         app_private.tool_allowed(b.user_id, 'meta_manager', 'report') as can_meta,
         app_private.tool_allowed(b.user_id, 'sales_manager', 'report') as can_sales,
         r.id as report_id, r.status as report_status, r.trigger as report_trigger, r.error as report_error, r.started_at, r.finished_at, r.viewed_at
  from app.brief b join app.client_roster cl on cl.client_id = b.client_id join app.app_user u on u.id = b.user_id
  left join lateral (select * from app.brief_report x where x.brief_id = b.id order by x.started_at desc limit 1) r on true`;

const mapReport = (r: Row) => ({
  id: r.id as string, status: r.status as 'running' | 'ready' | 'failed', trigger: r.trigger as 'schedule' | 'manual', error: (r.error ?? null) as string | null,
  startedAt: isoReq(r.started_at), finishedAt: iso(r.finished_at), unread: r.status === 'ready' && r.viewed_at == null,
});

function mapBrief(b: Row, me: User) {
  const mine = b.user_id === me.id;
  return {
    id: b.id as string, mine, recipient: { id: b.user_id as string, name: plainName(b.recipient_name) },
    // A person who lost the client should not keep reading its name.
    client: { id: b.client_id as string, name: mine && !b.can_client ? 'Client no longer available' : b.client_name as string },
    days: b.days as BriefDays, time: b.local_time as string, timezone: b.timezone as string, periodDays: n(b.period_days),
    includeMeta: b.include_meta as boolean, includeSales: b.include_sales as boolean,
    status: b.status as 'active' | 'paused', pauseReason: (b.pause_reason ?? null) as 'user' | 'access' | null, nextRunAt: iso(b.next_run_at),
    access: { ok: b.can_client && b.can_analyst, meta: b.can_meta as boolean, sales: b.can_sales as boolean },
    lastReport: b.report_id ? mapReport({ ...b, id: b.report_id, status: b.report_status, trigger: b.report_trigger, error: b.report_error }) : null,
    updatedAt: isoReq(b.updated_at),
  };
}

/** Recipients manage their own schedules. The Owner manages everyone's. Anyone else gets "not found". */
async function managed(q: Q, c: Ctx): Promise<Row> {
  if (!isUuid(c.params.id)) throw notFound('No such brief.');
  const [b] = await q`${BRIEF_SQL(q)} where b.id = ${c.params.id}`;
  if (!b || (b.user_id !== c.user.id && !c.user.canKillSwitch)) throw notFound('No such brief.');
  return b;
}
const briefOut = async (c: Ctx) => mapBrief(await managed(db(), c), c.user);

/** Saved copies belong to the recipient. The Owner can manage a schedule, and view an account, without opening its reports. */
const readsReports = (c: Ctx, recipientId: string) => !c.viewer && c.user.id === recipientId;

async function requireAccess(q: Q, me: User, recipientId: string, clientId: string): Promise<void> {
  const a = await briefAccess(q, recipientId, clientId);
  if (a.ok) return;
  await audit(q, { actorKind: 'user', actorUserId: me.id, action: 'access_denied', targetType: 'brief', outcome: 'denied',
    details: { reason: a.client ? 'agent_access' : 'client_access', recipient: recipientId, via: 'brief' } });
  const self = me.id === recipientId;
  if (!a.client) throw forbidden(self ? DENY_CLIENT : 'This person does not have access to that client.');
  throw forbidden(self ? "You don't have access to the Account Analyst. Ask an admin." : 'This person does not have access to the Account Analyst.');
}

const duplicate = (e: unknown): never => {
  if ((e as { code?: string })?.code === '23505') throw conflict('This person already has a brief with the same client, schedule and comparison.');
  throw e;
};

export const briefRoutes: Route[] = [
  { method: 'GET', path: '/briefs', auth: 'user', async handler(c) {
    const team = c.url.searchParams.get('scope') === 'team';
    if (team && !c.user.canKillSwitch) throw forbidden('Only the Owner can see other people\'s schedules.');
    const q = db();
    const rows = await q`${BRIEF_SQL(q)} ${team ? q`` : q`where b.user_id = ${c.user.id}`} order by u.display_name, cl.ordinal, b.created_at limit 500`;
    return { briefs: rows.map((b) => mapBrief(b, c.user)) };
  } },

  /** People and clients the signed-in person may schedule for, with the evidence each recipient can read today. */
  { method: 'GET', path: '/briefs/options', auth: 'user', async handler(c) {
    const q = db();
    const people = await q`
      select u.id, u.display_name, app_private.tool_allowed(u.id, 'account_analyst', 'report') as analyst,
             app_private.tool_allowed(u.id, 'meta_manager', 'report') as meta, app_private.tool_allowed(u.id, 'sales_manager', 'report') as sales
      from app.app_user u where u.active and u.role <> 'system' ${c.user.canKillSwitch ? q`` : q`and u.id = ${c.user.id}`}
      order by u.id <> ${c.user.id}, u.display_name limit 200`;
    const clients = await q`
      select a.user_id, cr.client_id, cr.name from app.user_client_access a join app.client_roster cr on cr.client_id = a.client_id
      where a.user_id = any(${people.map((p) => p.id as string)}::uuid[]) order by cr.ordinal`;
    return { recipients: people.map((p) => ({
      id: p.id as string, name: plainName(p.display_name), me: p.id === c.user.id, analyst: p.analyst === true, meta: p.meta === true, sales: p.sales === true,
      clients: clients.filter((x) => x.user_id === p.id).map((x) => ({ id: x.client_id as string, name: x.name as string })),
    })) };
  } },

  { method: 'POST', path: '/briefs', auth: 'user', async handler(c) {
    const body = await c.body(createBody);
    const recipientId = body.recipientId ?? c.user.id;
    if (recipientId !== c.user.id && !c.user.canKillSwitch) throw forbidden('You can only schedule briefs for yourself.');
    const q = db();
    await requireAccess(q, c.user, recipientId, body.clientId);
    const id = await q.begin(async (tx) => {
      await tx`select 1 from app.app_user where id = ${recipientId} for update`; // serializes the limit check
      const [count] = await tx`select count(*) as count from app.brief where user_id = ${recipientId}`;
      if (n(count?.count) >= MAX_BRIEFS_PER_USER) throw conflict(`A person can have at most ${MAX_BRIEFS_PER_USER} briefs.`);
      const [b] = await tx`
        insert into app.brief (user_id, client_id, days, local_time, timezone, period_days, include_meta, include_sales, next_run_at, created_by_user_id, updated_by_user_id)
        values (${recipientId}, ${body.clientId}, ${body.days}, ${body.time}, ${body.timezone}, ${body.periodDays}, ${body.includeMeta}, ${body.includeSales},
                ${nextRun(body, new Date())}, ${c.user.id}, ${c.user.id}) returning id`;
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'brief_create', targetType: 'brief', targetId: b!.id, clientId: body.clientId, outcome: 'allowed',
        details: { recipient: recipientId, days: body.days, time: body.time, timezone: body.timezone, periodDays: body.periodDays } });
      return b!.id as string;
    }).catch(duplicate);
    c.params.id = id as string;
    return briefOut(c);
  } },

  { method: 'GET', path: '/briefs/reports/:id', auth: 'user', async handler(c) {
    const q = db();
    if (!isUuid(c.params.id)) throw notFound('No such report.');
    const [r] = await q`select r.*, u.display_name as recipient_name from app.brief_report r join app.app_user u on u.id = r.user_id where r.id = ${c.params.id}`;
    if (!r || r.user_id !== c.user.id) throw notFound('No such report.');
    if (!readsReports(c, r.user_id)) throw forbidden(`Saved reports are private. Only ${plainName(r.recipient_name)} can open this copy.`);
    const access = await briefAccess(q, c.user.id, r.client_id);
    if (!access.ok) throw forbidden(access.client ? 'You no longer have access to the Account Analyst, so this report is locked.' : 'You no longer have access to this client, so this report is locked.');
    let content: BriefContent | null = null;
    if (r.content) {
      const saved = r.content as BriefContent;
      content = redact(saved, { meta: access.meta, sales: access.sales, sources: await availableSources(q, r.client_id) });
      if (saved.ads.state === 'unavailable' && saved.ads.reason === 'off') content.ads = saved.ads;
      if (saved.response.state === 'unavailable' && saved.response.reason === 'off') content.response = saved.response;
      if (!r.viewed_at) await q`update app.brief_report set viewed_at = now() where id = ${r.id} and viewed_at is null`;
    }
    return { ...mapReport(r), briefId: r.brief_id as string, content };
  } },

  { method: 'GET', path: '/briefs/:id', auth: 'user', async handler(c) {
    const b = await managed(db(), c);
    const open = readsReports(c, b.user_id);
    const rows = open ? await db()`select id, status, trigger, error, started_at, finished_at, viewed_at from app.brief_report
                                   where brief_id = ${b.id} order by started_at desc limit ${KEEP_REPORTS}` : [];
    return { brief: mapBrief(b, c.user), reports: rows.map(mapReport), reportsPrivate: !open };
  } },

  { method: 'PATCH', path: '/briefs/:id', auth: 'user', async handler(c) {
    const body = await c.body(patchBody);
    const q = db();
    await managed(q, c);
    await q.begin(async (tx) => {
      const [b] = await tx`select * from app.brief where id = ${c.params.id!} for update`;
      if (!b) throw notFound('No such brief.');
      const next: Schedule = { days: body.days ?? b.days, time: body.time ?? b.local_time, timezone: body.timezone ?? b.timezone };
      await tx`update app.brief set days = ${next.days}, local_time = ${next.time}, timezone = ${next.timezone}, period_days = ${body.periodDays ?? b.period_days},
                 include_meta = ${body.includeMeta ?? b.include_meta}, include_sales = ${body.includeSales ?? b.include_sales},
                 next_run_at = ${b.status === 'active' ? nextRun(next, new Date()) : null}, updated_by_user_id = ${c.user.id}, updated_at = now() where id = ${b.id}`;
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'brief_update', targetType: 'brief', targetId: b.id, clientId: b.client_id, outcome: 'allowed', details: { ...body, recipient: b.user_id } });
    }).catch(duplicate);
    return briefOut(c);
  } },

  { method: 'POST', path: '/briefs/:id/pause', auth: 'user', async handler(c) {
    const b = await managed(db(), c);
    const [done] = await db()`update app.brief set status = 'paused', pause_reason = 'user', next_run_at = null, updated_by_user_id = ${c.user.id}, updated_at = now()
                              where id = ${b.id} and status = 'active' returning id`;
    if (done) await audit(db(), { actorKind: 'user', actorUserId: c.user.id, action: 'brief_pause', targetType: 'brief', targetId: b.id, clientId: b.client_id, outcome: 'allowed', details: { recipient: b.user_id } });
    return briefOut(c);
  } },

  { method: 'POST', path: '/briefs/:id/resume', auth: 'user', async handler(c) {
    const b = await managed(db(), c);
    await requireAccess(db(), c.user, b.user_id, b.client_id);
    await db().begin(async (tx) => {
      const [cur] = await tx`select * from app.brief where id = ${b.id} for update`;
      if (!cur || cur.status === 'active') return;
      await tx`update app.brief set status = 'active', pause_reason = null, next_run_at = ${nextRun(scheduleOf(cur), new Date())},
                 updated_by_user_id = ${c.user.id}, updated_at = now() where id = ${b.id}`;
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'brief_resume', targetType: 'brief', targetId: b.id, clientId: b.client_id, outcome: 'allowed', details: { recipient: b.user_id } });
    });
    return briefOut(c);
  } },

  /** Starts a run as the recipient and returns at once; the client polls the report. */
  { method: 'POST', path: '/briefs/:id/run', auth: 'user', async handler(c) {
    const b = await managed(db(), c);
    if (await isKillSwitchOn(db())) throw new HttpError('kill_switch', 'The kill switch is on. Briefs are stopped until the Owner turns it off.');
    await requireAccess(db(), c.user, b.user_id, b.client_id);
    await failStale(db());
    const report = await db().begin(async (tx) => {
      await tx`select 1 from app.app_user where id = ${b.user_id} for update`;
      const [busy] = await tx`select count(*) as count from app.brief_report where user_id = ${b.user_id} and status = 'running'`;
      if (n(busy?.count) >= MAX_RUNNING_PER_USER) throw conflict('Too many briefs are already running. Try again in a minute.');
      const [r] = await tx`insert into app.brief_report (brief_id, user_id, client_id, trigger, requested_by_user_id)
                           values (${b.id}, ${b.user_id}, ${b.client_id}, 'manual', ${c.user.id}) on conflict do nothing returning *`;
      if (!r) throw conflict('This brief is already running.');
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'brief_run', targetType: 'brief', targetId: b.id, clientId: b.client_id, outcome: 'allowed', details: { recipient: b.user_id } });
      return r;
    }) as Row;
    void executeRun(report.id);
    return { report: mapReport(report) };
  } },

  { method: 'DELETE', path: '/briefs/:id', auth: 'user', async handler(c) {
    const b = await managed(db(), c);
    await db().begin(async (tx) => {
      await tx`delete from app.brief where id = ${b.id}`;
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'brief_delete', targetType: 'brief', targetId: b.id, clientId: b.client_id, outcome: 'allowed', details: { recipient: b.user_id } });
    });
    return { ok: true };
  } },
];
