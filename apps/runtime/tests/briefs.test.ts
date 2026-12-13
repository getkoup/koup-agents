import { describe, expect, test } from 'bun:test';
import {
  briefRoutes, buildAds, buildBookings, buildResponse, headline, label, nextRun, periodFor, redact, zonedInstant,
  type AdRow, type BookingRow, type BriefContent,
} from '../src/briefs.ts';
import { isTimeZone } from '@koup-agents/contracts';

const at = (s: string) => new Date(s);
const next = (days: 'daily' | 'weekdays' | 'monday', time: string, timezone: string, after: string) => nextRun({ days, time, timezone }, at(after)).toISOString();

describe('brief schedule', () => {
  test('time zones: names only', () => {
    for (const z of ['UTC', 'Asia/Kolkata', 'America/Denver', 'America/Argentina/Buenos_Aires']) expect(isTimeZone(z)).toBe(true);
    for (const z of ['', 'EST', '+05:30', 'Mars/Base', 'America/Denver; drop']) expect(isTimeZone(z)).toBe(false);
  });
  test('next slot is strictly later, on the recipient\'s calendar day', () => {
    expect(next('daily', '08:00', 'Asia/Kolkata', '2026-12-13T02:29:00Z')).toBe('2026-12-13T02:30:00.000Z');
    expect(next('daily', '08:00', 'Asia/Kolkata', '2026-12-13T02:30:00Z')).toBe('2026-12-14T02:30:00.000Z');
    // 20:00 UTC is already the next day in India.
    expect(next('daily', '00:30', 'Asia/Kolkata', '2026-12-13T18:45:00Z')).toBe('2026-12-13T19:00:00.000Z');
  });
  test('weekdays and Mondays use the local weekday', () => {
    expect(next('weekdays', '08:00', 'UTC', '2026-12-11T09:00:00Z')).toBe('2026-12-14T08:00:00.000Z'); // Friday to Monday
    expect(next('monday', '08:00', 'UTC', '2026-12-14T08:00:00Z')).toBe('2026-12-21T08:00:00.000Z');
    expect(next('monday', '06:00', 'Pacific/Auckland', '2026-12-13T12:00:00Z')).toBe('2026-12-13T17:00:00.000Z'); // Sunday in UTC, Monday there
  });
  test('daylight saving keeps the wall clock', () => {
    expect(next('daily', '08:00', 'America/New_York', '2026-03-07T14:00:00Z')).toBe('2026-03-08T12:00:00.000Z');
    expect(next('daily', '08:00', 'America/New_York', '2026-10-31T13:00:00Z')).toBe('2026-11-01T13:00:00.000Z');
  });
  test('a skipped time moves forward and a repeated time runs once', () => {
    expect(new Date(zonedInstant('2026-03-08', '02:30', 'America/New_York')).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(new Date(zonedInstant('2026-11-01', '01:30', 'America/New_York')).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(new Date(zonedInstant('2026-10-25', '02:30', 'Europe/Berlin')).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(next('daily', '01:30', 'America/New_York', '2026-11-01T05:30:00Z')).toBe('2026-11-02T06:30:00.000Z');
  });
});

const period = periodFor('2026-12-14', 7);
const row = (day: string, service: string | null, count: number, o: Partial<BookingRow> = {}): BookingRow => ({ day, service, source: 'Meta', cancelled: false, count, ...o });

describe('brief numbers', () => {
  test('expected value preserves zero prices, excludes cancellations and shows coverage in both periods',()=>{
    const b=buildBookings([
      row('2026-12-08','PPF',3,{priced:2,amountCents:12345}),
      row('2026-12-10','DM',1,{priced:1,amountCents:5000,cancelled:true}),
      row('2026-12-07','Tint',1,{priced:1,amountCents:0}),
    ],{current:4,previous:1},period);
    expect(b.pricing).toEqual({priced:{current:2,previous:1},amountCents:{current:12345,previous:0}});
    expect(b.bookings.current).toBe(3);
  });
  test('periods are adjacent and equal in length', () => {
    expect(period).toEqual({ from: '2026-12-08', to: '2026-12-14', previousFrom: '2026-12-01', previousTo: '2026-12-07', days: 7 });
  });
  test('bookings split by period, exclude cancelled, and rows add up to the total', () => {
    const rows = [row('2026-12-08', 'PPF', 3), row('2026-12-07', 'PPF', 1), row('2026-12-14', 'Tint', 2, { source: 'Google' }), row('2026-12-10', 'Tint', 4, { cancelled: true }), row('2026-12-02', null, 1)];
    const b = buildBookings(rows, { current: 20, previous: 10 }, period);
    expect(b.bookings).toEqual({ current: 5, previous: 2 });
    expect(b.cancelled).toEqual({ current: 4, previous: 0 });
    expect(b.byService.map((s) => [s.label, s.current, s.previous])).toEqual([['PPF', 3, 1], ['Tint', 2, 0], ['No service recorded', 0, 1]]);
    expect(b.byService[1]!.items).toEqual([{ label: 'Google', current: 2, previous: 0 }]);
    expect(b.byDay).toHaveLength(7);
    expect(b.byDay[0]).toEqual({ date: '2026-12-08', bookings: 3, previousDate: '2026-12-01', previousBookings: 0 });
    expect(b.byDay.reduce((t, d) => t + d.bookings, 0)).toBe(5);
  });
  test('long lists are folded, never dropped', () => {
    const rows = Array.from({ length: 40 }, (_, i) => row('2026-12-09', `Service ${i}`, i + 1));
    const b = buildBookings(rows, { current: 0, previous: 0 }, period);
    expect(b.byService).toHaveLength(10);
    expect(b.byService.at(-1)!.label).toBe('31 more');
    expect(b.byService.reduce((t, s) => t + s.current, 0)).toBe(820);
    for (const s of b.byService) expect(s.items.reduce((t, x) => t + x.current, 0)).toBe(s.current);
  });
  test('ad totals keep cents and fold small campaigns', () => {
    const rows: AdRow[] = Array.from({ length: 30 }, (_, i) => ({ campaignId: `c${i % 15}`, campaign: `Campaign ${i % 15}`, adId: `a${i}`, ad: null, current: true, spend: 0.1, leads: 1 }));
    rows.push({ campaignId: 'c0', campaign: 'Campaign 0', adId: 'a0', ad: null, current: false, spend: 5.25, leads: 2 });
    const a = buildAds(rows, 'USD', { current: 3, previous: 1 });
    expect(a.spend).toEqual({ current: 3, previous: 5.25 });
    expect(a.leads).toEqual({ current: 30, previous: 2 });
    expect(a.campaigns).toHaveLength(10);
    expect(Math.round(a.campaigns.reduce((t, c) => t + c.spend.current, 0) * 100)).toBe(300);
  });
  test('response times: median of reached contacts, no reply first', () => {
    const r = buildResponse([
      { contact: 'aaaaaaaa', createdAt: '2026-12-09T10:00:00.000Z', minutes: 4 },
      { contact: 'bbbbbbbb', createdAt: '2026-12-10T10:00:00.000Z', minutes: 90 },
      { contact: 'cccccccc', createdAt: '2026-12-11T10:00:00.000Z', minutes: null },
      { contact: 'dddddddd', createdAt: '2026-12-01T10:00:00.000Z', minutes: 30 },
    ], period);
    expect(r.current).toEqual({ contacts: 3, reached: 2, within5m: 1, within1h: 1, medianMinutes: 47 });
    expect(r.previous).toEqual({ contacts: 1, reached: 1, within5m: 0, within1h: 1, medianMinutes: 30 });
    expect(r.delayed.map((d) => d.contact)).toEqual(['cccccccc', 'bbbbbbbb']);
    expect(r.delayedTotal).toBe(2);
  });
  test('labels drop contact details', () => {
    expect(label(' call  +1 (555) 010-9999 or a@b.co ', 'none')).toBe('call [number] or [email]');
    expect(label('', 'none')).toBe('none');
  });
});

describe('brief privacy', () => {
  const bookings = { state: 'ready' as const, ...buildBookings([row('2026-12-09', 'PPF', 6), row('2026-12-02', 'PPF', 2)], { current: 9, previous: 9 }, period) };
  const content: BriefContent = {
    version: 1, clientName: 'Demo', period, headline: headline(bookings, 7), unchangedData: false, bookings,
    ads: { state: 'ready', ...buildAds([{ campaignId: 'c', campaign: 'Secret campaign', adId: 'a', ad: 'x', current: true, spend: 777, leads: 3 }], 'USD', bookings.bookings) },
    response: { state: 'ready', ...buildResponse([{ contact: 'cafebabe', createdAt: '2026-12-09T10:00:00.000Z', minutes: null }], period) },
  };
  const on = { meta: true, ghl: true };
  test('headline states the change from bookings only', () => {
    expect(content.headline).toBe('6 bookings in 7 days, 4 more than the 7 days before. PPF rose the most, by 4.');
  });
  test('a lost specialist removes that evidence completely', () => {
    const text = JSON.stringify(redact(content, { meta: false, sales: false, sources: on }));
    expect(text).not.toContain('Secret campaign');
    expect(text).not.toContain('777');
    expect(text).not.toContain('cafebabe');
    expect(redact(content, { meta: true, sales: true, sources: on })).toEqual(content);
  });
  test('a disconnected source removes its numbers, including the headline', () => {
    const r = redact(content, { meta: true, sales: true, sources: { meta: true, ghl: false } });
    expect(r.bookings.state).toBe('unavailable');
    expect(r.response.state).toBe('unavailable');
    expect(r.headline).not.toContain('6');
    expect(r.ads.state === 'ready' && r.ads.bookings).toBeNull();
  });
  test('every route needs a signed-in user, and fixed paths come before :id', () => {
    expect(briefRoutes.every((r) => r.auth === 'user')).toBe(true);
    const gets = briefRoutes.filter((r) => r.method === 'GET').map((r) => r.path);
    expect(gets.indexOf('/briefs/options')).toBeLessThan(gets.indexOf('/briefs/:id'));
  });
});
